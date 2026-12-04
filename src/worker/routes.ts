import { Hono, Context } from 'hono';
import { cors } from 'hono/cors';
import { Env, AuthInfo, Note, Message, NoteStatus, NoteSource } from './types';
import { authMiddleware, requireScope } from './auth';
import { checkRateLimit } from './ratelimit';
import * as repo from './repo';
import { publish } from './events';
import { ulid } from './ulid';
import { dispatchOutboundWebhook } from './webhook';
import { handleAgentInbound } from './stub';
import { ApiError } from './errors';

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
type AppEnv = { Bindings: Env; Variables: { auth: AuthInfo } };

export const app = new Hono<AppEnv>();

app.use('*', cors({
  origin: (origin, c) => {
    const allowed = c.env.CORS_ORIGINS?.split(',').map((s) => s.trim()) ?? [];
    if (allowed.length === 0 || allowed.includes('*') || allowed.includes(origin)) {
      return origin;
    }
    return '';
  },
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
  exposeHeaders: ['Retry-After'],
  credentials: false,
}));

app.onError((err, c) => {
  if (err instanceof ApiError) {
    return c.json(err.toProblem(), err.status);
  }
  console.error('Unhandled error:', err);
  return c.json({ type: 'about:blank', title: 'Internal server error', status: 500 }, 500);
});

const BASE = '/api/v1';

function getBearerToken(c: Context<AppEnv>): string {
  const header = c.req.header('Authorization');
  return header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function maybeRateLimit(c: Context<AppEnv>): Response | null {
  const token = getBearerToken(c);
  const decision = checkRateLimit(token, c.req.method, c.req.path);
  if (decision.limited) {
    const retryAfter = decision.retryAfter ?? 60;
    const body = {
      type: 'about:blank',
      title: 'Too many requests',
      status: 429,
      detail: `Retry after ${retryAfter}`,
    };
    return c.json(body, 429, { 'Retry-After': String(retryAfter) });
  }
  return null;
}

async function getOrStoreIdempotency(
  c: Context<AppEnv>,
  key: string,
  status: number,
  body: string,
): Promise<Response | null> {
  const auth = c.get('auth');
  const path = c.req.path;
  const existing = await repo.getIdempotencyRecord(c.env.D1, auth.id, key, path);
  if (existing) {
    return new Response(existing.body, {
      status: existing.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  await repo.putIdempotencyRecord(c.env.D1, auth.id, key, path, status, body);
  return null;
}

async function validateNotePayload(raw: string): Promise<{
  title?: string | null;
  body: string;
  source?: NoteSource;
  send?: boolean;
}> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
  }

  const result: { title?: string | null; body: string; source?: NoteSource; send?: boolean } = {
    body: '',
  };

  if (typeof parsed !== 'object' || parsed === null) {
    throw new ApiError(400, 'invalid_request', 'Body must be an object');
  }

  if (parsed.body === undefined) {
    throw new ApiError(400, 'invalid_request', 'body is required');
  }
  if (typeof parsed.body !== 'string') {
    throw new ApiError(400, 'invalid_request', 'body must be a string');
  }
  if (parsed.body.length > 16384) {
    throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
  }
  if (parsed.body.length === 0) {
    throw new ApiError(400, 'invalid_request', 'body must not be empty');
  }
  result.body = parsed.body;

  if (parsed.title !== undefined) {
    if (parsed.title !== null && typeof parsed.title !== 'string') {
      throw new ApiError(400, 'invalid_request', 'title must be a string or null');
    }
    if (typeof parsed.title === 'string' && parsed.title.length > 200) {
      throw new ApiError(400, 'invalid_request', 'title exceeds 200 characters');
    }
    result.title = parsed.title as string | null;
  }

  if (parsed.source !== undefined) {
    if (parsed.source !== 'pwa' && parsed.source !== 'tray' && parsed.source !== 'api') {
      throw new ApiError(400, 'invalid_request', 'source must be pwa/tray/api');
    }
    result.source = parsed.source as NoteSource;
  }

  if (parsed.send !== undefined) {
    if (typeof parsed.send !== 'boolean') {
      throw new ApiError(400, 'invalid_request', 'send must be a boolean');
    }
    result.send = parsed.send;
  }

  return result;
}

async function performSend(
  env: Env,
  ctx: ExecutionContext,
  noteId: string,
  origin: string,
  bodyOverride?: string,
): Promise<Note> {
  const note = await repo.getNote(env.D1, noteId);
  if (!note) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }
  if (note.status !== 'draft') {
    throw new ApiError(409, 'note_not_draft', 'Note is not in draft status');
  }

  if (bodyOverride !== undefined) {
    if (bodyOverride.length > 16384) {
      throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
    }
    await repo.updateNote(env.D1, noteId, { body: bodyOverride });
  }

  const messages = await repo.listMessages(env.D1, noteId, { limit: 100 });
  const hasUserMessage = messages.data.some((m) => m.role === 'user');
  if (!hasUserMessage) {
    const bodyToStore = bodyOverride ?? note.body;
    const userMessage: Message = {
      id: ulid(),
      note_id: noteId,
      role: 'user',
      body: bodyToStore,
      client_message_id: null,
      created_at: new Date().toISOString(),
    };
    await repo.insertMessage(env.D1, {
      note_id: noteId,
      role: 'user',
      body: bodyToStore,
      client_message_id: null,
    });
    await publish(env, {
      id: ulid(),
      type: 'message.created',
      at: userMessage.created_at,
      note_id: noteId,
      message: userMessage,
    });
  }

  await repo.setStatus(env.D1, noteId, 'queued', {
    sent_at: new Date().toISOString(),
  });

  const updatedNote = await repo.getNote(env.D1, noteId);
  if (!updatedNote) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  await publish(env, {
    id: ulid(),
    type: 'note.updated',
    at: new Date().toISOString(),
    note_id: noteId,
    note: updatedNote,
  });

  const allMessages = await repo.listMessages(env.D1, noteId, { limit: 100 });
  ctx.waitUntil(dispatchOutboundWebhook(env, ctx, updatedNote, allMessages.data, origin));

  return updatedNote;
}

// Health
app.get(`${BASE}/health`, (c) => {
  return c.json({ status: 'ok', time: new Date().toISOString() });
});

// List notes
app.get(`${BASE}/notes`, authMiddleware, requireScope('notes:read'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const url = new URL(c.req.url);
  const statusParam = url.searchParams.get('status');
  const cursor = url.searchParams.get('cursor') ?? undefined;
  const since = url.searchParams.get('since') ?? undefined;
  const limitParam = url.searchParams.get('limit');
  const limit = limitParam ? parseInt(limitParam, 10) : 30;

  if (limitParam && (Number.isNaN(limit) || limit < 1 || limit > 100)) {
    throw new ApiError(400, 'invalid_request', 'Invalid limit');
  }
  if (
    statusParam &&
    !['draft', 'queued', 'processing', 'done', 'error'].includes(statusParam)
  ) {
    throw new ApiError(400, 'invalid_request', 'Invalid status filter');
  }

  const result = await repo.listNotes(c.env.D1, {
    status: statusParam as NoteStatus | undefined,
    cursor,
    limit,
    since,
  });
  return c.json(result);
});

// Create note
app.post(`${BASE}/notes`, authMiddleware, requireScope('notes:write'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const raw = await c.req.text();
  const payload = await validateNotePayload(raw);
  const auth = c.get('auth');

  if (payload.send) {
    if (!auth.scopes.includes('notes:send')) {
      throw new ApiError(403, 'forbidden', 'Missing required scope: notes:send');
    }
  }

  const idempotencyKey = c.req.header('Idempotency-Key');
  if (idempotencyKey) {
    const existing = await getOrStoreIdempotency(c, idempotencyKey, 201, raw);
    if (existing) return existing;
  }

  const note = await repo.createNote(c.env.D1, {
    title: payload.title ?? null,
    body: payload.body,
    status: 'draft',
    source: payload.source ?? 'api',
    idempotency_key: idempotencyKey ?? null,
  });

  let responseStatus = 201;
  let responseBody: string;

  if (payload.send) {
    const origin = new URL(c.req.url).origin;
    const updatedNote = await performSend(c.env, c.executionCtx, note.id, origin, undefined);
    responseBody = JSON.stringify(updatedNote);
  } else {
    responseBody = JSON.stringify(note);
  }

  if (idempotencyKey) {
    const existing = await getOrStoreIdempotency(c, idempotencyKey, responseStatus, responseBody);
    if (existing) return existing;
  }

  return c.json(JSON.parse(responseBody), responseStatus);
});

// Get note with messages
app.get(`${BASE}/notes/:id`, authMiddleware, requireScope('notes:read'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const noteId = c.req.param('id');
  if (!ULID_PATTERN.test(noteId)) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }
  const note = await repo.getNote(c.env.D1, noteId);
  if (!note) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  const messagesLimitParam = c.req.query('messages_limit');
  const messagesLimit = messagesLimitParam ? parseInt(messagesLimitParam, 10) : 50;
  if (messagesLimitParam && (Number.isNaN(messagesLimit) || messagesLimit < 1 || messagesLimit > 100)) {
    throw new ApiError(400, 'invalid_request', 'Invalid messages_limit');
  }

  const messages = await repo.listMessages(c.env.D1, noteId, { limit: messagesLimit });
  return c.json({ ...note, messages: messages.data });
});

// Update note draft
app.put(`${BASE}/notes/:id`, authMiddleware, requireScope('notes:write'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const noteId = c.req.param('id');
  if (!ULID_PATTERN.test(noteId)) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  const raw = await c.req.text();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new ApiError(400, 'invalid_request', 'Body must be an object');
  }

  const title = parsed.title;
  const body = parsed.body;

  if (title === undefined && body === undefined) {
    throw new ApiError(400, 'invalid_request', 'At least one of title or body is required');
  }

  const note = await repo.getNote(c.env.D1, noteId);
  if (!note) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }
  if (note.status !== 'draft') {
    throw new ApiError(409, 'note_not_draft', 'Note is not in draft status');
  }

  if (title !== undefined) {
    if (title !== null && typeof title !== 'string') {
      throw new ApiError(400, 'invalid_request', 'title must be a string or null');
    }
    if (typeof title === 'string' && title.length > 200) {
      throw new ApiError(400, 'invalid_request', 'title exceeds 200 characters');
    }
  }
  if (body !== undefined) {
    if (typeof body !== 'string') {
      throw new ApiError(400, 'invalid_request', 'body must be a string');
    }
    if (body.length > 16384) {
      throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
    }
    if (body.length === 0) {
      throw new ApiError(400, 'invalid_request', 'body must not be empty');
    }
  }

  await repo.updateNote(c.env.D1, noteId, {
    title: title as string | null | undefined,
    body: body as string | undefined,
  });

  const updatedNote = await repo.getNote(c.env.D1, noteId);
  if (!updatedNote) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  await publish(c.env, {
    id: ulid(),
    type: 'note.updated',
    at: new Date().toISOString(),
    note_id: noteId,
    note: updatedNote,
  });

  return c.json(updatedNote);
});

// Delete note
app.delete(`${BASE}/notes/:id`, authMiddleware, requireScope('notes:write'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const noteId = c.req.param('id');
  if (!ULID_PATTERN.test(noteId)) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  const note = await repo.getNote(c.env.D1, noteId);
  if (!note) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  await repo.softDelete(c.env.D1, noteId);
  return c.body(null, 204);
});

// Send note
app.post(`${BASE}/notes/:id/send`, authMiddleware, requireScope('notes:send'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const noteId = c.req.param('id');
  if (!ULID_PATTERN.test(noteId)) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  const idempotencyKey = c.req.header('Idempotency-Key');
  const raw = await c.req.text();
  let bodyOverride: string | undefined;
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'body' in parsed
      ) {
        if (typeof parsed.body !== 'string') {
          throw new ApiError(400, 'invalid_request', 'body must be a string');
        }
        if (parsed.body.length > 16384) {
          throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
        }
        bodyOverride = parsed.body;
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
    }
  }

  if (idempotencyKey) {
    const existing = await getOrStoreIdempotency(c, idempotencyKey, 202, raw);
    if (existing) return existing;
  }

  const origin = new URL(c.req.url).origin;
  const updatedNote = await performSend(c.env, c.executionCtx, noteId, origin, bodyOverride);

  if (idempotencyKey) {
    const existing = await getOrStoreIdempotency(c, idempotencyKey, 202, JSON.stringify(updatedNote));
    if (existing) return existing;
  }

  return c.json(updatedNote, 202);
});

// List messages
app.get(`${BASE}/messages`, authMiddleware, requireScope('notes:read'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const noteId = c.req.query('note_id');
  if (!noteId || !ULID_PATTERN.test(noteId)) {
    throw new ApiError(400, 'invalid_request', 'note_id is required and must be a valid ULID');
  }

  const cursor = c.req.query('cursor') ?? undefined;
  const limitParam = c.req.query('limit');
  const limit = limitParam ? parseInt(limitParam, 10) : 30;
  if (limitParam && (Number.isNaN(limit) || limit < 1 || limit > 100)) {
    throw new ApiError(400, 'invalid_request', 'Invalid limit');
  }

  const result = await repo.listMessages(c.env.D1, noteId, { cursor, limit });
  return c.json(result);
});

// Create message
app.post(`${BASE}/messages`, authMiddleware, async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const idempotencyKey = c.req.header('Idempotency-Key');
  const raw = await c.req.text();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new ApiError(400, 'invalid_request', 'Body must be an object');
  }

  const noteId = parsed.note_id;
  const body = parsed.body;
  const role = (parsed.role as 'user' | 'agent' | 'system') ?? 'user';
  const clientMessageId = parsed.client_message_id as string | null | undefined;

  if (typeof noteId !== 'string' || !ULID_PATTERN.test(noteId)) {
    throw new ApiError(400, 'invalid_request', 'note_id must be a valid ULID');
  }
  if (typeof body !== 'string') {
    throw new ApiError(400, 'invalid_request', 'body must be a string');
  }
  if (body.length > 16384) {
    throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
  }
  if (role !== 'user' && role !== 'agent' && role !== 'system') {
    throw new ApiError(400, 'invalid_request', 'role must be user/agent/system');
  }

  const note = await repo.getNote(c.env.D1, noteId);
  if (!note) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  const auth = c.get('auth');

  if (auth.kind === 'user') {
    if (role !== 'user') {
      throw new ApiError(403, 'forbidden', 'User token can only create role=user messages');
    }
    if (!auth.scopes.includes('notes:write')) {
      throw new ApiError(403, 'forbidden', 'Missing required scope: notes:write');
    }
    if (note.status !== 'draft') {
      throw new ApiError(409, 'note_not_draft', 'Note is not in draft status');
    }
  } else {
    if (role === 'user') {
      throw new ApiError(403, 'forbidden', 'Service token cannot create role=user messages');
    }
    if (!auth.scopes.includes('messages:write')) {
      throw new ApiError(403, 'forbidden', 'Missing required scope: messages:write');
    }
  }

  const insertedMessage: Message = {
    id: ulid(),
    note_id: noteId,
    role,
    body,
    client_message_id: clientMessageId ?? null,
    created_at: new Date().toISOString(),
  };
  await repo.insertMessage(c.env.D1, {
    note_id: noteId,
    role,
    body,
    client_message_id: clientMessageId ?? null,
  });

  if (role === 'agent' && (note.status === 'queued' || note.status === 'processing')) {
    await repo.setStatus(c.env.D1, noteId, 'done', {
      completed_at: new Date().toISOString(),
    });
  }

  await publish(c.env, {
    id: ulid(),
    type: 'message.created',
    at: insertedMessage.created_at,
    note_id: noteId,
    message: insertedMessage,
  });

  const updatedNote = await repo.getNote(c.env.D1, noteId);
  if (updatedNote) {
    await publish(c.env, {
      id: ulid(),
      type: 'note.updated',
      at: new Date().toISOString(),
      note_id: noteId,
      note: updatedNote,
    });
  }

  const responseBody = JSON.stringify(insertedMessage);
  if (idempotencyKey) {
    const existing = await getOrStoreIdempotency(c, idempotencyKey, 201, responseBody);
    if (existing) return existing;
  }

  return c.json(insertedMessage, 201);
});

// Stream proxy to DO
app.get(`${BASE}/stream`, authMiddleware, requireScope('notes:read'), async (c) => {
  const rate = maybeRateLimit(c);
  if (rate) return rate;

  const auth = c.get('auth');
  const ns = c.env.NoteHub;
  const doId = ns.idFromName(auth.id);
  const stub = ns.get(doId);

  const url = new URL(c.req.url);
  url.pathname = '/subscribe';
  url.searchParams.delete('cursor');
  const cursorParam = c.req.query('cursor');
  if (cursorParam) {
    url.searchParams.set('cursor', cursorParam);
  }

  const proxyReq = new Request(url.toString(), {
    method: 'GET',
    headers: c.req.raw.headers,
  });
  return stub.fetch(proxyReq);
});

// Inbound agent webhook
app.post(`${BASE}/webhooks/agent`, async (c) => {
  const rawBody = await c.req.text();

  // Try HMAC signature first
  const signatureHeader = c.req.header('X-Webhook-Signature') ?? '';
  const secret = c.env.AGENT_WEBHOOK_SECRET;
  let hmacValid = false;
  if (secret) {
    try {
      hmacValid = await verifyWebhookSignature(secret, signatureHeader, rawBody);
    } catch {
      hmacValid = false;
    }
  }

  if (!hmacValid) {
    // Fallback to service token auth
    await authMiddleware(c, async () => {});
    const auth = c.get('auth');
    if (auth.kind !== 'service' || !auth.scopes.includes('messages:write')) {
      throw new ApiError(403, 'forbidden', 'Missing required scope: messages:write');
    }
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new ApiError(400, 'invalid_request', 'Body must be an object');
  }

  const noteId = parsed.note_id;
  const body = parsed.body;
  const status = (parsed.status as 'done' | 'error') ?? 'done';
  const errorCode = parsed.error_code as string | null | undefined;
  const errorMessage = parsed.error_message as string | null | undefined;
  const clientMessageId = parsed.client_message_id as string | null | undefined;

  if (typeof noteId !== 'string' || !ULID_PATTERN.test(noteId)) {
    throw new ApiError(400, 'invalid_request', 'note_id must be a valid ULID');
  }
  if (typeof body !== 'string') {
    throw new ApiError(400, 'invalid_request', 'body must be a string');
  }
  if (body.length > 16384) {
    throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
  }
  if (status !== 'done' && status !== 'error') {
    throw new ApiError(400, 'invalid_request', 'status must be done or error');
  }

  const idempotencyKey = c.req.header('Idempotency-Key');
  if (idempotencyKey) {
    const auth = c.get('auth');
    const path = c.req.path;
    const existing = await repo.getIdempotencyRecord(c.env.D1, auth.id, idempotencyKey, path);
    if (existing) {
      return new Response(existing.body, {
        status: existing.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  await handleAgentInbound(c.env, {
    note_id: noteId,
    body,
    status,
    error_code: errorCode ?? null,
    error_message: errorMessage ?? null,
    client_message_id: clientMessageId ?? null,
  });

  const note = await repo.getNote(c.env.D1, noteId);
  if (!note) {
    throw new ApiError(404, 'note_not_found', 'Note not found');
  }

  const responseBody = JSON.stringify({
    ...note,
    messages: (await repo.listMessages(c.env.D1, noteId, { limit: 100 })).data,
  });

  if (idempotencyKey) {
    const auth = c.get('auth');
    await repo.putIdempotencyRecord(c.env.D1, auth.id, idempotencyKey, c.req.path, 201, responseBody);
  }

  return c.json(JSON.parse(responseBody), 201);
});
