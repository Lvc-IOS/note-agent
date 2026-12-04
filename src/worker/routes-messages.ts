import { Hono } from 'hono';
import { ApiError } from './errors';
import { authMiddleware, requireScope } from './auth';
import * as repo from './repo';
import { publish } from './events';
import { ulid } from './ulid';
import type { Message, MessageRole } from './types';
import { AppEnv, readJson, rateLimit, withIdempotency, ULID_RE } from './http';

export const messagesRoutes = new Hono<AppEnv>();

messagesRoutes.use('*', authMiddleware);
messagesRoutes.use('*', rateLimit);

messagesRoutes.get('/', requireScope('notes:read'), async (c) => {
  const noteId = c.req.query('note_id');
  if (!noteId || !ULID_RE.test(noteId)) {
    throw new ApiError(400, 'invalid_request', 'note_id is required and must be a valid ULID');
  }

  const note = await repo.getNote(c.env.DB, noteId);
  if (!note) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }

  const cursor = c.req.query('cursor') ?? undefined;
  const limitParam = c.req.query('limit');
  const limit = limitParam ? parseInt(limitParam, 10) : 30;
  if (limitParam && (Number.isNaN(limit) || limit < 1 || limit > 100)) {
    throw new ApiError(400, 'invalid_request', 'Invalid limit');
  }

  const result = await repo.listMessages(c.env.DB, noteId, { cursor, limit });
  return c.json(result);
});

messagesRoutes.post('/', async (c) => {
  return await withIdempotency(c, async () => {
    const parsed = await readJson(c);

    const noteId = parsed.note_id;
    const body = parsed.body;
    const role = (parsed.role as MessageRole) ?? 'user';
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
    if (role !== 'user' && role !== 'agent' && role !== 'system') {
      throw new ApiError(400, 'invalid_request', 'role must be user/agent/system');
    }

    const auth = c.get('auth');
    const note = await repo.getNote(c.env.DB, noteId);
    if (!note) {
      throw new ApiError(404, 'not_found', 'Note not found');
    }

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

    // Idempotency on client_message_id (UNIQUE)
    if (clientMessageId) {
      const existing = await c.env.DB
        .prepare(
          'SELECT id, note_id, role, body, client_message_id, created_at FROM messages WHERE note_id = ? AND client_message_id = ? LIMIT 1'
        )
        .bind(noteId, clientMessageId)
        .first<{
          id: string;
          note_id: string;
          role: MessageRole;
          body: string;
          client_message_id: string | null;
          created_at: string;
        }>();

      if (existing) {
        const existingMessage: Message = {
          id: existing.id,
          note_id: existing.note_id,
          role: existing.role,
          body: existing.body,
          client_message_id: existing.client_message_id ?? undefined,
          created_at: existing.created_at,
        };
        return c.json(existingMessage, 200);
      }
    }

    const now = new Date().toISOString();
    const message: Message = {
      id: ulid(),
      note_id: noteId,
      role,
      body,
      client_message_id: clientMessageId ?? null,
      created_at: now,
    };

    await repo.insertMessage(c.env.DB, {
      note_id: noteId,
      role,
      body,
      client_message_id: clientMessageId ?? null,
    });

    let statusChanged = false;
    if (role === 'agent' && (note.status === 'queued' || note.status === 'processing')) {
      await repo.setStatus(c.env.DB, noteId, 'done', {
        completed_at: new Date().toISOString(),
      });
      statusChanged = true;
    }

    await publish(c.env, {
      id: ulid(),
      type: 'message.created',
      at: message.created_at,
      note_id: noteId,
      message,
    });

    if (statusChanged) {
      const updated = await repo.getNote(c.env.DB, noteId);
      if (updated) {
        await publish(c.env, {
          id: ulid(),
          type: 'note.updated',
          at: new Date().toISOString(),
          note_id: noteId,
          note: updated,
        });
      }
    }

    return c.json(message, 201);
  });
});
