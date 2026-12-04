import { ulid } from './ulid';
import type { D1Database } from '@cloudflare/workers-types';
import type { Note, Message, NoteStatus, NoteSource, MessageRole } from './types';

interface NoteRow {
  id: string;
  title: string | null;
  body: string;
  status: NoteStatus;
  source: NoteSource;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  completed_at: string | null;
}

interface MessageRow {
  id: string;
  note_id: string;
  role: MessageRole;
  body: string;
  client_message_id: string | null;
  created_at: string;
}

interface IdempotencyRow {
  status_code: number;
  response_body: string;
}

function mapNote(row: NoteRow): Note {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    status: row.status,
    source: row.source,
    error_code: row.error_code ?? undefined,
    error_message: row.error_message ?? undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
    sent_at: row.sent_at ?? undefined,
    completed_at: row.completed_at ?? undefined,
  };
}

function mapMessage(row: MessageRow): Message {
  return {
    id: row.id,
    note_id: row.note_id,
    role: row.role,
    body: row.body,
    client_message_id: row.client_message_id ?? undefined,
    created_at: row.created_at,
  };
}

function encodeCursor(updatedAt: string, id: string): string {
  const raw = `${updatedAt}|${id}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  const btoa = (globalThis as { btoa?: (data: string) => string }).btoa;
  if (!btoa) throw new Error('btoa not available');
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

function decodeCursor(cursor: string): [string, string] {
  const base64 = cursor.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);

  const atob = (globalThis as { atob?: (data: string) => string }).atob;
  if (!atob) throw new Error('atob not available');
  const binary = atob(padded);

  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const raw = new TextDecoder().decode(bytes);
  const separatorIdx = raw.lastIndexOf('|');
  if (separatorIdx === -1) {
    throw new Error('Invalid cursor');
  }

  return [raw.slice(0, separatorIdx), raw.slice(separatorIdx + 1)];
}

export interface ListNotesOptions {
  status?: NoteStatus;
  cursor?: string;
  limit?: number;
  since?: string;
}

export interface ListNotesResult {
  data: Note[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface ListMessagesOptions {
  cursor?: string;
  limit?: number;
}

export interface ListMessagesResult {
  data: Message[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface IdempotencyRecord {
  status: number;
  body: string;
}

export async function createNote(
  db: D1Database,
  input: {
    title?: string | null;
    body: string;
    status: NoteStatus;
    source: NoteSource;
    idempotency_key?: string | null;
  }
): Promise<Note> {
  const id = ulid();
  const now = new Date().toISOString();
  const title = input.title ?? null;

  await db
    .prepare(
      `INSERT INTO notes (id, title, body, status, source, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(id, title, input.body, input.status, input.source, input.idempotency_key ?? null, now, now)
    .run();

  return {
    id,
    title,
    body: input.body,
    status: input.status,
    source: input.source,
    created_at: now,
    updated_at: now,
    error_code: undefined,
    error_message: undefined,
    sent_at: undefined,
    completed_at: undefined,
  };
}

export async function getNote(db: D1Database, id: string): Promise<Note | null> {
  const row = await db
    .prepare(
      `SELECT id, title, body, status, source, error_code, error_message,
              created_at, updated_at, sent_at, completed_at
       FROM notes
       WHERE id = ? AND deleted_at IS NULL`
    )
    .bind(id)
    .first<NoteRow>();

  return row ? mapNote(row) : null;
}

export async function listNotes(
  db: D1Database,
  options: ListNotesOptions = {}
): Promise<ListNotesResult> {
  const limit = options.limit ?? 30;
  const queryLimit = limit + 1;
  const params: unknown[] = [];

  let sql = `SELECT id, title, body, status, source, error_code, error_message,
                    created_at, updated_at, sent_at, completed_at
             FROM notes
             WHERE deleted_at IS NULL`;

  if (options.status) {
    sql += ' AND status = ?';
    params.push(options.status);
  }

  if (options.since) {
    sql += ' AND updated_at > ?';
    params.push(options.since);
  }

  if (options.cursor) {
    const [updatedAt, id] = decodeCursor(options.cursor);
    sql += ' AND (updated_at < ? OR (updated_at = ? AND id < ?))';
    params.push(updatedAt, updatedAt, id);
  }

  sql += ' ORDER BY updated_at DESC, id DESC LIMIT ?';
  params.push(queryLimit);

  const result = await db.prepare(sql).bind(...params).all<NoteRow>();
  const rows = result.results ?? [];

  const data = rows.slice(0, limit).map(mapNote);
  const hasMore = rows.length > limit;
  let nextCursor: string | null = null;

  if (hasMore && rows.length >= limit) {
    const last = rows[limit - 1];
    nextCursor = encodeCursor(last.updated_at, last.id);
  }

  return {
    data,
    next_cursor: nextCursor,
    has_more: hasMore,
  };
}

export async function updateNote(
  db: D1Database,
  id: string,
  updates: { title?: string | null; body?: string }
): Promise<Note | null> {
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      `UPDATE notes
       SET title = COALESCE(?, title),
           body = COALESCE(?, body),
           updated_at = ?
       WHERE id = ? AND status = 'draft' AND deleted_at IS NULL`
    )
    .bind(updates.title ?? null, updates.body ?? null, now, id)
    .run();

  if (result.meta.rows_written === 0) {
    return null;
  }

  return getNote(db, id);
}

export async function softDelete(db: D1Database, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare('UPDATE notes SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
    .bind(now, id)
    .run();
}

export async function insertMessage(
  db: D1Database,
  input: {
    note_id: string;
    role: MessageRole;
    body: string;
    client_message_id?: string | null;
  }
): Promise<Message> {
  const id = ulid();
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO messages (id, note_id, role, body, client_message_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(id, input.note_id, input.role, input.body, input.client_message_id ?? null, now)
    .run();

  return {
    id,
    note_id: input.note_id,
    role: input.role,
    body: input.body,
    client_message_id: input.client_message_id ?? undefined,
    created_at: now,
  };
}

export async function listMessages(
  db: D1Database,
  noteId: string,
  options: ListMessagesOptions = {}
): Promise<ListMessagesResult> {
  const limit = options.limit ?? 50;
  const queryLimit = limit + 1;
  const params: unknown[] = [noteId];

  let sql = `SELECT id, note_id, role, body, client_message_id, created_at
             FROM messages
             WHERE note_id = ?`;

  if (options.cursor) {
    sql += ' AND id > ?';
    params.push(options.cursor);
  }

  sql += ' ORDER BY created_at ASC, id ASC LIMIT ?';
  params.push(queryLimit);

  const result = await db.prepare(sql).bind(...params).all<MessageRow>();
  const rows = result.results ?? [];

  const data = rows.slice(0, limit).map(mapMessage);
  const hasMore = rows.length > limit;
  const nextCursor = hasMore && rows.length >= limit ? rows[limit - 1].id : null;

  return {
    data,
    next_cursor: nextCursor,
    has_more: hasMore,
  };
}

export async function setStatus(
  db: D1Database,
  noteId: string,
  status: NoteStatus,
  fields: {
    error_code?: string | null;
    error_message?: string | null;
    sent_at?: string | null;
    completed_at?: string | null;
  } = {}
): Promise<Note | null> {
  const now = new Date().toISOString();

  const result = await db
    .prepare(
      `UPDATE notes
       SET status = ?,
           error_code = COALESCE(?, error_code),
           error_message = COALESCE(?, error_message),
           sent_at = COALESCE(?, sent_at),
           completed_at = COALESCE(?, completed_at),
           updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`
    )
    .bind(
      status,
      fields.error_code ?? null,
      fields.error_message ?? null,
      fields.sent_at ?? null,
      fields.completed_at ?? null,
      now,
      noteId
    )
    .run();

  if (result.meta.rows_written === 0) {
    return null;
  }

  return getNote(db, noteId);
}

export async function getIdempotencyRecord(
  db: D1Database,
  tokenId: string,
  key: string,
  path: string
): Promise<IdempotencyRecord | null> {
  const row = await db
    .prepare('SELECT status_code, response_body FROM idempotency_keys WHERE token_id = ? AND key = ? AND path = ?')
    .bind(tokenId, key, path)
    .first<IdempotencyRow>();

  return row ? { status: row.status_code, body: row.response_body } : null;
}

export async function putIdempotencyRecord(
  db: D1Database,
  tokenId: string,
  key: string,
  path: string,
  status: number,
  body: string
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR IGNORE INTO idempotency_keys (key, token_id, path, status_code, response_body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(key, tokenId, path, status, body, now)
    .run();
}
