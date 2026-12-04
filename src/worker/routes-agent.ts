import { Hono } from 'hono';
import { ApiError } from './errors';
import { authMiddleware } from './auth';
import { verifyWebhookSignature } from './crypto';
import { handleAgentInbound } from './stub';
import { AppEnv, withIdempotency, ULID_RE } from './http';
import * as repo from './repo';

export const agentRoutes = new Hono<AppEnv>();

agentRoutes.post('/agent', async (c) => {
  const rawBody = await c.req.text();

  // Authentication: Bearer service key or HMAC signature
  const authorization = c.req.header('Authorization');
  const signatureHeader = c.req.header('X-Webhook-Signature');
  let authMode: 'bearer' | 'hmac' | null = null;

  if (authorization) {
    await authMiddleware(c, async () => {});
    const auth = c.get('auth');
    if (auth.kind !== 'service' || !auth.scopes.includes('messages:write')) {
      throw new ApiError(403, 'forbidden', 'Missing required scope: messages:write');
    }
    authMode = 'bearer';
  } else if (c.env.AGENT_WEBHOOK_SECRET && signatureHeader) {
    let valid = false;
    try {
      valid = await verifyWebhookSignature(c.env.AGENT_WEBHOOK_SECRET, signatureHeader, rawBody);
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new ApiError(401, 'unauthorized', 'Invalid signature');
    }
    authMode = 'hmac';
  } else {
    throw new ApiError(401, 'unauthorized', 'Missing credentials');
  }

  const process = async (): Promise<Response> => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ApiError(400, 'invalid_request', 'Body must be an object');
    }

    const noteId = parsed.note_id;
    const body = parsed.body;
    const status = (parsed.status as 'done' | 'error') ?? 'done';
    const errorCode = parsed.error_code as string | null | undefined;
    const errorMessage = parsed.error_message as string | null | undefined;
    const clientMessageId = parsed.client_message_id as string | null | undefined;

    if (typeof noteId !== 'string' || !ULID_RE.test(noteId)) {
      throw new ApiError(400, 'invalid_request', 'note_id must be a valid ULID');
    }
    if (typeof body !== 'string') {
      throw new ApiError(400, 'invalid_request', 'body must be a string');
    }
    if (body.length > 16384) {
      throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
    }
    if (body.length === 0) {
      throw new ApiError(400, 'invalid_request', 'body must not be empty');
    }
    if (status !== 'done' && status !== 'error') {
      throw new ApiError(400, 'invalid_request', 'status must be done or error');
    }

    await handleAgentInbound(c.env, {
      note_id: noteId,
      body,
      status,
      error_code: errorCode ?? null,
      error_message: errorMessage ?? null,
      client_message_id: clientMessageId ?? null,
    });

    const note = await repo.getNote(c.env.DB, noteId);
    if (!note) {
      throw new ApiError(404, 'not_found', 'Note not found');
    }
    const messages = await repo.listMessages(c.env.DB, noteId, { limit: 100 });
    return c.json({ ...note, messages: messages.data }, 201);
  };

  if (authMode === 'bearer') {
    return await withIdempotency(c, async () => {
      return process();
    });
  }

  return await process();
});
