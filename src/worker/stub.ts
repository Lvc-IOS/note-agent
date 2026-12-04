import { Env, Message } from './types';
import { getNote, insertMessage, setStatus } from './repo';
import { publish } from './events';
import { ulid } from './ulid';
import { verifyWebhookSignature } from './crypto';
import { ApiError } from './errors';

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export async function handleAgentInbound(
  env: Env,
  input: {
    note_id: string;
    body: string;
    status?: 'done' | 'error';
    error_code?: string | null;
    error_message?: string | null;
    client_message_id?: string | null;
  },
): Promise<void> {
  const {
    note_id,
    body,
    status = 'done',
    error_code = null,
    error_message = null,
    client_message_id = null,
  } = input;

  if (!ULID_PATTERN.test(note_id)) {
    throw new ApiError(400, 'invalid_request', 'note_id must be a valid ULID');
  }

  const note = await getNote(env.DB, note_id);
  if (!note) {
    throw new ApiError(404, 'not_found', 'Note not found');
  }
  if (note.status === 'draft') {
    throw new ApiError(409, 'note_not_draft', 'Note is still a draft');
  }

  const role = status === 'error' ? 'system' : 'agent';
  const now = new Date().toISOString();

  // Idempotency per client_message_id (if provided)
  if (client_message_id) {
    const existing = await env.DB.prepare(
      'SELECT id FROM messages WHERE note_id = ? AND client_message_id = ? LIMIT 1'
    )
      .bind(note_id, client_message_id)
      .first<{ id: string }>();
    if (existing) {
      return; // already processed, do nothing
    }
  }

  const message: Message = {
    id: ulid(),
    note_id,
    role,
    body,
    client_message_id: client_message_id ?? null,
    created_at: now,
  };

  await insertMessage(env.DB, {
    note_id,
    role,
    body,
    client_message_id: client_message_id ?? null,
  });

  await setStatus(env.DB, note_id, status, {
    error_code,
    error_message,
    completed_at: now,
  });

  const updatedNote = await getNote(env.DB, note_id);
  await publish(env, {
    id: ulid(),
    type: 'message.created',
    at: now,
    note_id,
    message,
  });
  if (updatedNote) {
    await publish(env, {
      id: ulid(),
      type: 'note.updated',
      at: now,
      note_id,
      note: updatedNote,
    });
  }
}

export async function stubAgent(
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  rawBody: string,
  signatureHeader: string,
): Promise<void> {
  const secret = env.AGENT_WEBHOOK_SECRET;
  if (!secret) {
    throw new ApiError(500, 'webhook_not_configured', 'Stub agent HMAC secret missing');
  }

  const valid = await verifyWebhookSignature(secret, signatureHeader, rawBody);
  if (!valid) {
    throw new ApiError(401, 'invalid_signature', 'Invalid signature');
  }

  let payload: { note?: { id?: string; body?: string } };
  try {
    payload = JSON.parse(rawBody) as { note?: { id?: string; body?: string } };
  } catch {
    throw new ApiError(400, 'invalid_request', 'Invalid webhook payload');
  }

  const noteId = payload?.note?.id;
  if (!noteId) {
    throw new ApiError(400, 'invalid_request', 'Missing note.id');
  }

  ctx.waitUntil(
    (async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const noteBody = payload?.note?.body ?? '';
      const digest = noteBody.slice(0, 140);
      const text = `Ricevuto: "${digest}". (risposta stub, nessun agente reale collegato)`;
      await handleAgentInbound(env, {
        note_id: noteId,
        body: text,
        status: 'done',
        client_message_id: ulid(),
      });
    })(),
  );
}
