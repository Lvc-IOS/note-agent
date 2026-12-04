import { describe, it, expect, afterEach, vi } from 'vitest';
import { makeKey, api } from './helpers';
import { signWebhook, verifyWebhookSignature } from '../src/worker/crypto';
import { ulid } from '../src/worker/ulid';

type CapturedOutbound = {
  headers: Headers;
  body: string;
  url: string;
};

const originalFetch = globalThis.fetch.bind(globalThis);

let capturedOutbound: CapturedOutbound | null = null;

function mockAgentWebhook(status = 200) {
  capturedOutbound = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('https://agent.test/hook')) {
      const reqInit = (init ?? {}) as RequestInit;
      const headers = new Headers(reqInit.headers);
      const body = (reqInit.body as string | null) ?? '';
      capturedOutbound = { headers, body, url };
      return new Response(status === 204 ? null : 'ok', {
        status,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
    return originalFetch(input, init);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

async function createDraft(token: string, body = 'hello') {
  const res = await api(
    '/notes',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    },
    token
  );
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; status: string; title: string | null; body: string };
}

async function waitForNoteStatus(
  noteId: string,
  token: string,
  expected: string[],
  timeoutMs = 3000
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await api(`/notes/${noteId}`, {}, token);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { status: string; messages?: unknown[] };
    if (expected.includes(data.status)) return data;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for status ${expected.join('|')}`);
}

async function readStreamUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
  timeoutMs = 3000
) {
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const readPromise = reader.read();
    const timeoutPromise = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), Math.max(deadline - Date.now(), 0))
    );
    const result = await Promise.race([readPromise, timeoutPromise]);
    if (result === null) {
      throw new Error(`Timed out waiting for stream event ${needle}`);
    }
    const { value, done } = result as ReadableStreamReadResult<Uint8Array>;
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.includes(needle)) return;
  }
  throw new Error(`Timed out waiting for stream event ${needle}`);
}

describe('API flow tests', () => {
  it('sends a draft note and transitions to processing', async () => {
    const user = await makeKey('user');
    const note = await createDraft(user.token);

    mockAgentWebhook(200);
    const sendRes = await api(`/notes/${note.id}/send`, { method: 'POST' }, user.token);
    expect(sendRes.status).toBe(202);

    const detail = await waitForNoteStatus(note.id, user.token, ['processing', 'queued', 'done']);
    expect(detail.status).not.toBe('draft');

    const messagesRes = await api(`/notes/${note.id}`, {}, user.token);
    const full = (await messagesRes.json()) as { messages?: Array<{ role: string; body: string }> };
    expect(full.messages?.some((m) => m.role === 'user' && m.body === 'hello')).toBe(true);

    // second send must conflict
    const sendAgain = await api(`/notes/${note.id}/send`, { method: 'POST' }, user.token);
    expect(sendAgain.status).toBe(409);

    // update after send must conflict
    const updateRes = await api(
      `/notes/${note.id}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'changed' }),
      },
      user.token
    );
    expect(updateRes.status).toBe(409);
    const updateJson = (await updateRes.json()) as { code?: string };
    expect(updateJson.code).toBe('note_not_draft');

    // verify captured outbound webhook
    expect(capturedOutbound).not.toBeNull();
    const signature = capturedOutbound!.headers.get('X-Webhook-Signature');
    expect(signature).toBeTruthy();
    expect(await verifyWebhookSignature('test-webhook-secret', signature!, capturedOutbound!.body)).toBe(true);

    const outboundBody = JSON.parse(capturedOutbound!.body);
    expect(outboundBody.event).toBe('note.sent');
    expect(outboundBody.note.id).toBe(note.id);
    expect(outboundBody.callback.reply_url).toMatch(/\/api\/v1\/webhooks\/agent$/);
  });

  it('is idempotent for send with same Idempotency-Key', async () => {
    const user = await makeKey('user');
    const note = await createDraft(user.token);

    mockAgentWebhook(200);

    const init = {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem-send-1' },
    };

    const first = await api(`/notes/${note.id}/send`, init, user.token);
    expect(first.status).toBe(202);
    const firstBody = await first.clone().text();

    const second = await api(`/notes/${note.id}/send`, init, user.token);
    expect(second.status).toBe(202);
    const secondBody = await second.clone().text();
    expect(secondBody).toBe(firstBody);
  });

  it('retries failing outbound webhook and eventually errors', async () => {
    const user = await makeKey('user');
    const note = await createDraft(user.token);

    mockAgentWebhook(500);

    const sendRes = await api(`/notes/${note.id}/send`, { method: 'POST' }, user.token);
    expect(sendRes.status).toBe(202);

    const detail = await waitForNoteStatus(note.id, user.token, ['error'], 3500);
    expect(detail.status).toBe('error');

    const fullRes = await api(`/notes/${note.id}`, {}, user.token);
    const full = (await fullRes.json()) as {
      error_code?: string | null;
      messages?: Array<{ role: string; body: string }>;
    };
    expect(full.error_code).toBe('webhook_failed');
    expect(full.messages?.some((m) => m.role === 'system')).toBe(true);
  });

  it('handles inbound agent webhook', async () => {
    const user = await makeKey('user');
    const service = await makeKey('service');

    const note = await createDraft(user.token);

    // put note into processing
    mockAgentWebhook(200);
    const sendRes = await api(`/notes/${note.id}/send`, { method: 'POST' }, user.token);
    expect(sendRes.status).toBe(202);
    await waitForNoteStatus(note.id, user.token, ['processing']);

    const payload = {
      note_id: note.id,
      body: 'agent reply',
      status: 'done',
      client_message_id: 'client-agent-1',
    };

    // service key inbound
    const inbound1 = await api(
      '/webhooks/agent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      service.token
    );
    expect(inbound1.status).toBe(201);

    let detailRes = await api(`/notes/${note.id}`, {}, service.token);
    let detail = (await detailRes.json()) as {
      status: string;
      messages: Array<{ role: string; body: string; client_message_id?: string | null }>;
    };
    expect(detail.status).toBe('done');
    expect(detail.messages.some((m) => m.role === 'agent' && m.body === 'agent reply')).toBe(true);

    // duplicate client_message_id should not create another agent message
    const inbound2 = await api(
      '/webhooks/agent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      service.token
    );
    expect(inbound2.status).toBe(201);
    detailRes = await api(`/notes/${note.id}`, {}, service.token);
    detail = (await detailRes.json()) as {
      messages: Array<{ role: string; client_message_id?: string | null }>;
    };
    const agentMsgs = detail.messages.filter(
      (m) => m.role === 'agent' && m.client_message_id === 'client-agent-1'
    );
    expect(agentMsgs).toHaveLength(1);

    // no auth nor signature -> 401
    const noAuth = await api('/webhooks/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(noAuth.status).toBe(401);

    // user key -> 403
    const userInbound = await api(
      '/webhooks/agent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      user.token
    );
    expect(userInbound.status).toBe(403);

    // non-existent note -> 404
    const randomNoteId = ulid();
    const notFound = await api(
      '/webhooks/agent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, note_id: randomNoteId }),
      },
      service.token
    );
    expect(notFound.status).toBe(404);

    // draft note -> 409
    const draftNote = await createDraft(user.token);
    const draftInbound = await api(
      '/webhooks/agent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, note_id: draftNote.id, client_message_id: 'draft-client' }),
      },
      service.token
    );
    expect(draftInbound.status).toBe(409);

    // valid HMAC without Bearer -> 201
    const hmacBody = JSON.stringify({
      note_id: note.id,
      body: 'hmac reply',
      status: 'done',
      client_message_id: 'client-hmac-1',
    });
    const sig = await signWebhook('test-webhook-secret', hmacBody);
    const hmacRes = await api('/webhooks/agent', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': sig,
      },
      body: hmacBody,
    });
    expect(hmacRes.status).toBe(201);
  });

  it('enforces message role permissions', async () => {
    const user = await makeKey('user');
    const service = await makeKey('service');
    const note = await createDraft(user.token);

    const userMsg = await api(
      '/messages',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_id: note.id, body: 'user msg', role: 'user' }),
      },
      user.token
    );
    expect(userMsg.status).toBe(201);

    const userAgent = await api(
      '/messages',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_id: note.id, body: 'agent by user', role: 'agent' }),
      },
      user.token
    );
    expect(userAgent.status).toBe(403);

    const serviceAgent = await api(
      '/messages',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_id: note.id, body: 'agent by service', role: 'agent' }),
      },
      service.token
    );
    expect(serviceAgent.status).toBe(201);
  });

  it('streams SSE note.created events', async () => {
    const user = await makeKey('user');

    const sseRes = await api('/stream', {}, user.token);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('Content-Type')).toContain('text/event-stream');
    if (!sseRes.body) throw new Error('No body');

    const reader = sseRes.body.getReader();

    const createRes = await api(
      '/notes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'sse note' }),
      },
      user.token
    );
    expect(createRes.status).toBe(201);

    await readStreamUntil(reader, 'event: note.created', 3000);
    await reader.cancel();
  });

  it('rate limits after 11 send requests', async () => {
    const user = await makeKey('user');
    const note = await createDraft(user.token);

    mockAgentWebhook(200);

    let saw429 = false;

    for (let i = 0; i < 11; i++) {
      const res = await api(`/notes/${note.id}/send`, { method: 'POST' }, user.token);
      // first may be 202, later 409, eventually 429
      if (res.status === 429) {
        saw429 = true;
        expect(res.headers.get('Retry-After')).toBeTruthy();
        break;
      }
      expect([202, 409]).toContain(res.status);
    }

    // ensure at least one 429 (break may have only 202/409 if rate limit not triggered,
    // but then the loop would have ended after 11 without 429)
    if (!saw429) {
      // send one extra to trigger
      const extra = await api(`/notes/${note.id}/send`, { method: 'POST' }, user.token);
      if (extra.status === 429) {
        saw429 = true;
        expect(extra.headers.get('Retry-After')).toBeTruthy();
      }
    }

    expect(saw429).toBe(true);
  });
});
