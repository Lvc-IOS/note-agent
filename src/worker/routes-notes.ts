import { Hono, Context } from 'hono';
import type { Note, Message, NoteStatus } from './types';
import { authMiddleware, requireScope } from './auth';
import * as repo from './repo';
import { publish } from './events';
import { ulid } from './ulid';
import { dispatchOutboundWebhook } from './webhook';
import { ApiError } from './errors';
import {
  AppEnv,
  ULID_RE,
  json,
  readJson,
  validateBody,
  withIdempotency,
  rateLimit,
} from './http';

const noteStatusValues: NoteStatus[] = ['draft', 'queued', 'processing', 'done', 'error'];

export const notesRoutes = new Hono<AppEnv>();

notesRoutes.use('*', authMiddleware);
notesRoutes.use('*', rateLimit);

export async function sendNoteFlow(
  c: Context<AppEnv>,
  noteId: string,
  overrideBody?: string
): Promise<Note> {
  const initialNote = await repo.getNote(c.env.DB, noteId);
  if (!initialNote) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }
  if (initialNote.status !== 'draft') {
    throw new ApiError(409, 'note_already_sent', 'Note is not in draft status');
  }

  let finalBody = initialNote.body;
  if (overrideBody !== undefined) {
    const validBody = validateBody(overrideBody, true);
    await repo.updateNote(c.env.DB, noteId, { body: validBody });
    const refreshed = await repo.getNote(c.env.DB, noteId);
    if (!refreshed) {
      throw new ApiError(404, 'not_found', 'Note not found');
    }
    finalBody = refreshed.body;
  }

  const now = new Date().toISOString();
  const userMessage: Message = {
    id: ulid(),
    note_id: noteId,
    role: 'user',
    body: finalBody,
    client_message_id: null,
    created_at: now,
  };

  await repo.insertMessage(c.env.DB, {
    note_id: noteId,
    role: 'user',
    body: finalBody,
    client_message_id: null,
  });

  await publish(c.env, {
    id: ulid(),
    type: 'message.created',
    at: now,
    note_id: noteId,
    message: userMessage,
  });

  await repo.setStatus(c.env.DB, noteId, 'queued', {
    sent_at: now,
  });

  const updatedNote = await repo.getNote(c.env.DB, noteId);
  if (!updatedNote) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  await publish(c.env, {
    id: ulid(),
    type: 'note.updated',
    at: new Date().toISOString(),
    note_id: noteId,
    note: updatedNote,
  });

  c.executionCtx.waitUntil(
    dispatchOutboundWebhook(
      c.env,
      c.executionCtx,
      updatedNote,
      [userMessage],
      new URL(c.req.url).origin
    )
  );

  return updatedNote;
}

notesRoutes.get('/', requireScope('notes:read'), async (c) => {
  const url = new URL(c.req.url);
  const statusParam = url.searchParams.get('status');
  const cursor = url.searchParams.get('cursor') ?? undefined;
  const since = url.searchParams.get('since') ?? undefined;
  const limitParam = url.searchParams.get('limit');
  const limit = limitParam ? parseInt(limitParam, 10) : 30;

  if (limitParam && (Number.isNaN(limit) || limit < 1 || limit > 100)) {
    throw new ApiError(400, 'invalid_request', 'Invalid limit');
  }

  if (statusParam && !noteStatusValues.includes(statusParam as NoteStatus)) {
    throw new ApiError(400, 'invalid_request', 'Invalid status filter');
  }

  try {
    const result = await repo.listNotes(c.env.DB, {
      status: statusParam as NoteStatus | undefined,
      cursor,
      limit,
      since,
    });
    return json(result);
  } catch (err) {
    if (err instanceof Error && err.message === 'Invalid cursor') {
      throw new ApiError(400, 'invalid_request', 'Invalid cursor');
    }
    throw err;
  }
});

notesRoutes.post('/', requireScope('notes:write'), async (c) => {
  const parsed = await readJson(c);

  const body = validateBody(parsed.body, true);
  if (!body) {
    throw new ApiError(400, 'invalid_request', 'body is required');
  }

  let title: string | null | undefined;
  if (parsed.title !== undefined) {
    if (parsed.title !== null && typeof parsed.title !== 'string') {
      throw new ApiError(400, 'invalid_request', 'title must be a string or null');
    }
    if (typeof parsed.title === 'string' && parsed.title.length > 200) {
      throw new ApiError(400, 'invalid_request', 'title exceeds 200 characters');
    }
    title = parsed.title as string | null;
  }

  const source = (parsed.source as 'pwa' | 'tray' | 'api') ?? 'api';
  if (source !== 'pwa' && source !== 'tray' && source !== 'api') {
    throw new ApiError(400, 'invalid_request', 'source must be pwa/tray/api');
  }

  let send = false;
  if (parsed.send !== undefined) {
    if (typeof parsed.send !== 'boolean') {
      throw new ApiError(400, 'invalid_request', 'send must be a boolean');
    }
    send = parsed.send;
  }

  const auth = c.get('auth');
  if (send && !auth.scopes.includes('notes:send')) {
    throw new ApiError(403, 'forbidden', 'Missing required scope: notes:send');
  }

  const response = await withIdempotency(c, async () => {
    const note = await repo.createNote(c.env.DB, {
      title: title ?? null,
      body,
      status: 'draft',
      source,
      idempotency_key: null,
    });

    await publish(c.env, {
      id: ulid(),
      type: 'note.created',
      at: note.created_at,
      note_id: note.id,
      note,
    });

    let finalNote = note;
    if (send) {
      finalNote = await sendNoteFlow(c, note.id);
    }

    return json(finalNote, 201);
  });

  return response;
});

notesRoutes.get('/:id', requireScope('notes:read'), async (c) => {
  const noteId = (c.req.param('id') ?? '');
  if (!ULID_RE.test(noteId)) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  const note = await repo.getNote(c.env.DB, noteId);
  if (!note) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  const messagesLimitParam = c.req.query('messages_limit');
  const messagesLimit = messagesLimitParam ? parseInt(messagesLimitParam, 10) : 50;
  if (messagesLimitParam && (Number.isNaN(messagesLimit) || messagesLimit < 1 || messagesLimit > 100)) {
    throw new ApiError(400, 'invalid_request', 'Invalid messages_limit');
  }

  const messages = await repo.listMessages(c.env.DB, noteId, { limit: messagesLimit });

  return json({ ...note, messages: messages.data });
});

notesRoutes.put('/:id', requireScope('notes:write'), async (c) => {
  const noteId = (c.req.param('id') ?? '');
  if (!ULID_RE.test(noteId)) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  const parsed = await readJson(c);

  let hasAny = false;
  let titleVal: string | null | undefined;
  let bodyVal: string | undefined;

  if ('title' in parsed) {
    hasAny = true;
    const title = parsed.title;
    if (title !== null && typeof title !== 'string') {
      throw new ApiError(400, 'invalid_request', 'title must be a string or null');
    }
    if (typeof title === 'string' && title.length > 200) {
      throw new ApiError(400, 'invalid_request', 'title exceeds 200 characters');
    }
    titleVal = title as string | null;
  }

  if ('body' in parsed) {
    hasAny = true;
    const v = parsed.body;
    if (v === undefined || v === null) {
      throw new ApiError(400, 'invalid_request', 'body is required');
    }
    if (typeof v !== 'string') {
      throw new ApiError(400, 'invalid_request', 'body must be a string');
    }
    if (v.length > 16384) {
      throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
    }
    if (v.length === 0) {
      throw new ApiError(400, 'invalid_request', 'body must not be empty');
    }
    bodyVal = v;
  }

  if (!hasAny) {
    throw new ApiError(400, 'invalid_request', 'At least one of title or body is required');
  }

  const note = await repo.getNote(c.env.DB, noteId);
  if (!note) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }
  if (note.status !== 'draft') {
    throw new ApiError(409, 'note_not_draft', 'Note is not in draft status');
  }

  await repo.updateNote(c.env.DB, noteId, {
    title: titleVal,
    body: bodyVal,
  });

  const updated = await repo.getNote(c.env.DB, noteId);
  if (!updated) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  await publish(c.env, {
    id: ulid(),
    type: 'note.updated',
    at: new Date().toISOString(),
    note_id: noteId,
    note: updated,
  });

  return json(updated);
});

notesRoutes.delete('/:id', requireScope('notes:write'), async (c) => {
  const noteId = (c.req.param('id') ?? '');
  if (!ULID_RE.test(noteId)) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  // Idempotent soft-delete: return 404 only if the row never existed,
  // and 204 even if it was already soft-deleted.
  const exists = await c.env.DB
    .prepare('SELECT id FROM notes WHERE id = ? LIMIT 1')
    .bind(noteId)
    .first<{ id: string }>();

  if (!exists) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  await repo.softDelete(c.env.DB, noteId);
  return new Response(null, { status: 204 });
});

notesRoutes.post('/:id/send', requireScope('notes:send'), async (c) => {
  const noteId = (c.req.param('id') ?? '');
  if (!ULID_RE.test(noteId)) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  let overrideBody: string | undefined;
  const raw = await c.req.text();

  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new ApiError(400, 'invalid_request', 'Body must be an object');
      }
      if ('body' in parsed) {
        const v = parsed.body;
        if (typeof v !== 'string') {
          throw new ApiError(400, 'invalid_request', 'body must be a string');
        }
        if (v.length > 16384) {
          throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
        }
        if (v.length === 0) {
          throw new ApiError(400, 'invalid_request', 'body must not be empty');
        }
        overrideBody = v;
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
    }
  }

  const response = await withIdempotency(c, async () => {
    const note = await sendNoteFlow(c, noteId, overrideBody);
    return json(note, 202);
  });

  return response;
});
