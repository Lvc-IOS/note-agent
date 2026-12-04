import { Env, Note, Message } from './types';
import { getNote, insertMessage, setStatus } from './repo';
import { publish } from './events';
import { ulid } from './ulid';
import { signWebhook } from './crypto';
import { stubAgent } from './stub';

const DEFAULT_BACKOFF_MS = [5000, 30000, 120000];

export interface WebhookDispatchOptions {
  delaysMs?: number[];
}

async function recordDelivery(
  env: Env,
  eventId: string,
  noteId: string,
  urlHost: string | null,
  attempt: number,
  statusCode: number | null,
  lastError: string | null,
  nextRetryAt: string | null,
): Promise<void> {
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO webhook_deliveries
       (id, note_id, event_id, url_host, status_code, attempt, next_retry_at, last_error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      noteId,
      eventId,
      urlHost,
      statusCode,
      attempt,
      nextRetryAt,
      lastError,
      new Date().toISOString(),
    )
    .run();
}

async function markWebhookError(
  env: Env,
  note: Note,
  errorCode: string,
  errorMessage: string,
): Promise<void> {
  const now = new Date().toISOString();

  await setStatus(env.DB, note.id, 'error', {
    error_code: errorCode,
    error_message: errorMessage,
  });

  const systemMessage: Message = {
    id: ulid(),
    note_id: note.id,
    role: 'system',
    body: errorMessage,
    client_message_id: null,
    created_at: now,
  };
  await insertMessage(env.DB, {
    note_id: note.id,
    role: 'system',
    body: errorMessage,
    client_message_id: null,
  });

  const updatedNote = await getNote(env.DB, note.id);
  if (updatedNote) {
    await publish(env, {
      id: ulid(),
      type: 'message.created',
      at: now,
      note_id: note.id,
      message: systemMessage,
    });
    await publish(env, {
      id: ulid(),
      type: 'note.updated',
      at: now,
      note_id: note.id,
      note: updatedNote,
    });
  }
}

export async function dispatchOutboundWebhook(
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  note: Note,
  messages: Message[],
  origin: string,
  options: WebhookDispatchOptions = {},
): Promise<void> {
  const eventId = ulid();
  const rawPayload = {
    event: 'note.sent',
    id: eventId,
    created_at: new Date().toISOString(),
    note,
    messages,
    callback: {
      reply_url: `${origin}/api/v1/webhooks/agent`,
    },
  };
  const rawBody = JSON.stringify(rawPayload);

  const secret = env.AGENT_WEBHOOK_SECRET;
  if (!secret) {
    await markWebhookError(env, note, 'webhook_not_configured', 'AGENT_WEBHOOK_SECRET not set');
    return;
  }

  const signatureHeader = await signWebhook(secret, rawBody);
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'note-agent/0.1',
    'X-Webhook-Signature': signatureHeader,
  };

  const configuredUrl = env.AGENT_WEBHOOK_URL;

  let delaysMs = options.delaysMs ?? DEFAULT_BACKOFF_MS;
  const webhookDelays = (env as unknown as { WEBHOOK_DELAYS_MS?: string }).WEBHOOK_DELAYS_MS;
  if (!options.delaysMs && webhookDelays) {
    const parsed = webhookDelays
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => !Number.isNaN(n));
    if (parsed.length > 0) {
      delaysMs = parsed;
    }
  }

  const totalAttempts = 1 + delaysMs.length;
  let success = false;

  if (configuredUrl && configuredUrl.length > 0) {
    let lastError = '';

    for (let attemptIndex = 0; attemptIndex < totalAttempts; attemptIndex++) {
      const attemptNumber = attemptIndex + 1;
      const willRetry = attemptIndex < delaysMs.length;
      const nextRetryAt = willRetry
        ? new Date(Date.now() + delaysMs[attemptIndex]).toISOString()
        : null;

      let response: Response | undefined;
      let fetchError: string | null = null;

      try {
        response = await fetch(configuredUrl, {
          method: 'POST',
          headers,
          body: rawBody,
        });
      } catch (err) {
        fetchError = err instanceof Error ? err.message : 'fetch failed';
      }

      const statusCode = response?.status ?? null;
      const host = (() => {
        try {
          return new URL(configuredUrl).host;
        } catch {
          return null;
        }
      })();

      await recordDelivery(
        env,
        eventId,
        note.id,
        host,
        attemptNumber,
        statusCode,
        fetchError,
        nextRetryAt,
      );

      if (response?.ok) {
        success = true;
        break;
      }

      const retryable =
        !response ||
        response.status === 408 ||
        response.status === 409 ||
        response.status === 429 ||
        response.status >= 500;

      if (!retryable) {
        const reason = response
          ? `HTTP ${response.status}`
          : fetchError ?? 'unknown error';
        await markWebhookError(env, note, 'webhook_rejected', reason);
        return;
      }

      lastError = fetchError ?? (response ? `HTTP ${response.status}` : 'unknown');
      if (willRetry) {
        await new Promise((resolve) => setTimeout(resolve, delaysMs[attemptIndex]));
      }
    }

    if (!success) {
      await markWebhookError(env, note, 'webhook_failed', lastError || 'webhook failed after retries');
      return;
    }
  } else if (env.STUB_AGENT === 'true') {
    try {
      await stubAgent(env, ctx, rawBody, signatureHeader);
      success = true;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'stub agent failed';
      await markWebhookError(env, note, 'webhook_failed', reason);
      return;
    }
  } else {
    await markWebhookError(
      env,
      note,
      'webhook_not_configured',
      'AGENT_WEBHOOK_URL is not set and STUB_AGENT is not "true"',
    );
    return;
  }

  if (!success) {
    return;
  }

  await setStatus(env.DB, note.id, 'processing', {});
  const updatedNote = await getNote(env.DB, note.id);
  if (updatedNote) {
    await publish(env, {
      id: ulid(),
      type: 'note.updated',
      at: new Date().toISOString(),
      note_id: updatedNote.id,
      note: updatedNote,
    });
  }
}
