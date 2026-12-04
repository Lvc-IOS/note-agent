import { ulid } from './ulid';
import type { Env, Note, Message } from './types';

export interface StreamEvent {
  id: string;
  type: 'note.created' | 'note.updated' | 'message.created' | 'heartbeat';
  at: string;
  note_id?: string;
  note?: Note;
  message?: Message;
}

export async function publish(env: Env, event: StreamEvent): Promise<void> {
  const payload: StreamEvent = { ...event };

  if (!payload.id) {
    payload.id = ulid();
  }
  if (!payload.at) {
    payload.at = new Date().toISOString();
  }

  const id = env.NOTE_HUB.idFromName('main');
  const stub = env.NOTE_HUB.get(id);

  await stub.fetch('http://note-hub/publish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
