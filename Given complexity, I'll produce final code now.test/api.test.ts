import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { env, SELF, createExecutionContext } from "cloudflare:test";
import { makeKey, api } from "./helpers";
import { sha256Hex, hmacSha256Hex, verifyWebhookSignature } from "../src/worker/crypto";
import { getNote, listMessages } from "../src/worker/repo";
import type { Note, Message } from "../src/worker/types";

let realFetch: typeof fetch;
const activeStubs: Array<{
  pattern: string;
  handler: (input: string, init?: RequestInit) => Promise<Response>;
}> = [];

function stubAgentWebhook(handler: (input: string, init?: RequestInit) => Promise<Response>) {
  activeStubs.push({ pattern: "https://agent.test/hook", handler });
}

beforeEach(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input);
    for (const stub of activeStubs) {
      if (url.includes(stub.pattern)) {
        return stub.handler(url, init);
      }
    }
    return realFetch(input, init);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  activeStubs.length = 0;
});

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function expectProblem(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/problem+json");
}

async function createDraft(token: string, overrides: Record<string, unknown> = {}) {
  const res = await api(
    "/notes",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "hello", ...overrides }),
    },
    token
  );
  expect(res.status).toBe(201);
  const note = await res.json<Note>();
  return note;
}

async function waitForStatus(token: string, noteId: string, wanted: string, deadlineMs = 3000) {
  const end = Date.now() + deadlineMs;
  while (Date.now() < end) {
    const res = await api(`/notes/${noteId}`, {}, token);
    if (res.status === 200) {
      const note = await res.json<Note>();
      if (note.status === wanted) return note;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`status did not become ${wanted} within ${deadlineMs}ms`);
}

describe("API tests", () => {
  it("GET /health is unauthenticated and returns ok", async () => {
    const res = await api("/health");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
  });

  it("auth failures", async () => {
    // no bearer
    const res1 = await api("/notes");
    expect(res1.status).toBe(401);
    expectProblem(res1);
    const p1 = await res1.json();
    expect(typeof p1.code).toBe("string");

    // invalid token
    const res2 = await api("/notes", {}, "nta_invalid");
    expect(res2.status).toBe(401);
    expectProblem(res2);
    const p2 = await res2.json();
    expect(typeof p2.code).toBe("string");

    // revoked token
    const key = await makeKey("user", ["notes:read"]);
    await env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE key_hash = ?")
      .bind(new Date().toISOString(), await sha256Hex(key.token))
      .run();
    const res3 = await api("/notes", {}, key.token);
    expect(res3.status).toBe(401);

    // service key on POST /notes -> 403
    const svc = await makeKey("service", ["messages:write"]);
    const res4 = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "x" }),
      },
      svc.token
    );
    expect(res4.status).toBe(403);
    expectProblem(res4);
  });

  it("CRUD notes", async () => {
    const key = await makeKey("user", ["notes:read", "notes:write"]);
    const token = key.token;

    // create
    const created = await createDraft(token, { body: "first note", title: "T1", source: "api" });
    expect(created.status).toBe("draft");
    expect(created.id).toMatch(ULID_RE);
    expect(created.body).toBe("first note");

    // list contains
    const listRes = await api("/notes", {}, token);
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    expect(list.data.some((n: Note) => n.id === created.id)).toBe(true);

    // get with messages empty
    const getRes = await api(`/notes/${created.id}`, {}, token);
    expect(getRes.status).toBe(200);
    const detail = await getRes.json();
    expect(detail.id).toBe(created.id);
    expect(Array.isArray(detail.messages)).toBe(true);
    expect(detail.messages.length).toBe(0);

    // update
    const updRes = await api(
      `/notes/${created.id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "updated body", title: "T1-updated" }),
      },
      token
    );
    expect(updRes.status).toBe(200);
    const updated = await updRes.json<Note>();
    expect(updated.body).toBe("updated body");
    expect(updated.title).toBe("T1-updated");
    expect(updated.status).toBe("draft");

    // delete then get 404
    const delRes = await api(`/notes/${created.id}`, { method: "DELETE" }, token);
    expect(delRes.status).toBe(204);
    const afterDel = await api(`/notes/${created.id}`, {}, token);
    expect(afterDel.status).toBe(404);

    // body > 16384
    const bigRes = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "a".repeat(16385) }),
      },
      token
    );
    expect(bigRes.status).toBe(413);
    expectProblem(bigRes);

    // empty body -> 400
    const emptyRes = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "" }),
      },
      token
    );
    expect(emptyRes.status).toBe(400);
    expectProblem(emptyRes);

    // invalid ULID path -> 404
    const invalidIdRes = await api("/notes/bad-id", {}, token);
    expect(invalidIdRes.status).toBe(404);

    // status filter + pagination
    const noteA = await createDraft(token, { body: "A for filter" });
    const noteB = await createDraft(token, { body: "B for filter" });
    const sendToken = await makeKey("user", ["notes:send", "notes:read", "notes:write"]);
    await stubAgentWebhook(async () => new Response("ok", { status: 200 }));
    await api(`/notes/${noteB.id}/send`, { method: "POST" }, sendToken.token);
    // Wait until noteB is queued (or beyond), and noteA remains draft
    const filterRes = await api("/notes?status=draft", {}, token);
    expect(filterRes.status).toBe(200);
    const drafts = await filterRes.json();
    expect(drafts.data.some((n: Note) => n.id === noteA.id)).toBe(true);
    expect(drafts.data.some((n: Note) => n.id === noteB.id)).toBe(false);

    const limitRes = await api("/notes?limit=1", {}, token);
    expect(limitRes.status).toBe(200);
    const limited = await limitRes.json();
    expect(limited.data.length).toBe(1);
    expect(limited.has_more).toBe(true);
    expect(limited.next_cursor).toBeTruthy();
  });

  it("send flow", async () => {
    const sendKey = await makeKey("user", ["notes:read", "notes:write", "notes:send"]);
    const token = sendKey.token;
    await stubAgentWebhook(async () => new Response("ok", { status: 200 }));

    const note = await createDraft(token, { body: "will be sent" });
    const sendRes = await api(`/notes/${note.id}/send`, { method: "POST" }, token);
    expect(sendRes.status).toBe(202);
    const sent = await sendRes.json<Note>();
    // sendNoteFlow returns queued immediately; processing happens later
    expect(sent.status).toBe("queued");

    const detailRes = await api(`/notes/${note.id}?messages_limit=10`, {}, token);
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.messages.some((m: Message) => m.role === "user")).toBe(true);

    // second send -> 409
    const secondSend = await api(`/notes/${note.id}/send`, { method: "POST" }, token);
    expect(secondSend.status).toBe(409);
    expectProblem(secondSend);
    const p = await secondSend.json();
    expect(p.code).toBe("note_already_sent");

    // PUT after send -> 409 note_not_draft
    const putRes = await api(
      `/notes/${note.id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "nope" }),
      },
      token
    );
    expect(putRes.status).toBe(409);
    const putBody = await putRes.json();
    expect(putBody.code).toBe("note_not_draft");
  });

  it("idempotency for note creation and send", async () => {
    const token = (await makeKey("user", ["notes:read", "notes:write", "notes:send"])).token;
    const idemKey = "idem-note-" + Math.random().toString(36).slice(2);

    const payload = { body: "idem note", title: "ID" };
    const res1 = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      },
      token
    );
    expect(res1.status).toBe(201);
    const note1 = await res1.json<Note>();

    const res2 = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      },
      token
    );
    expect(res2.status).toBe(201);
    const note2 = await res2.json<Note>();
    expect(note2.id).toBe(note1.id);

    const countRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM notes WHERE id = ?")
      .bind(note1.id)
      .first<{ cnt: number }>();
    expect(Number(countRow?.cnt)).toBe(1);

    // idempotent send on a fresh note
    const note3 = await createDraft(token, { body: "idem send note" });
    const sendKey = "idem-send-" + Math.random().toString(36).slice(2);
    await stubAgentWebhook(async () => new Response("ok", { status: 200 }));

    const s1 = await api(`/notes/${note3.id}/send`, {
      method: "POST",
      headers: { "Idempotency-Key": sendKey },
    }, token);
    expect(s1.status).toBe(202);

    const s2 = await api(`/notes/${note3.id}/send`, {
      method: "POST",
      headers: { "Idempotency-Key": sendKey },
    }, token);
    expect(s2.status).toBe(202);

    const body1 = await s1.json();
    const body2 = await s2.json();
    expect(body2.id).toBe(body1.id);

    const msgCountRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM messages WHERE note_id = ? AND role = 'user'"
    )
      .bind(note3.id)
      .first<{ cnt: number }>();
    expect(Number(msgCountRow?.cnt)).toBe(1);
  });

  it("outbound webhook receives valid signature and proper event body", async () => {
    const token = (await makeKey("user", ["notes:read", "notes:write", "notes:send"])).token;
    const captured: { init?: RequestInit; rawBody?: string } = {};
    let resolveCapture: (v: unknown) => void = () => {};
    const capturePromise = new Promise((res) => (resolveCapture = res));

    await stubAgentWebhook(async (_, init) => {
      captured.init = init;
      captured.rawBody = typeof init?.body === "string" ? init.body : undefined;
      resolveCapture(undefined);
      return new Response("ok", { status: 200 });
    });

    const note = await createDraft(token, { body: "webhook body" });
    const sendRes = await api(`/notes/${note.id}/send`, { method: "POST" }, token);
    expect(sendRes.status).toBe(202);
    await capturePromise;

    expect(captured.init).toBeTruthy();
    const sigHeader = (captured.init!.headers as Record<string, string>)["X-Webhook-Signature"] ?? "";
    expect(sigHeader).toContain("t=");
    expect(sigHeader).toContain("v1=");
    const secret = "test-webhook-secret";
    const valid = await verifyWebhookSignature(secret, sigHeader, captured.rawBody!);
    expect(valid).toBe(true);

    const payload = JSON.parse(captured.rawBody!);
    expect(payload.event).toBe("note.sent");
    expect(payload.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(payload.note.id).toBe(note.id);
    expect(String(payload.callback.reply_url).endsWith("/api/v1/webhooks/agent")).toBe(true);
  });

  it("outbound webhook failures lead to note error and system message", async () => {
    const token = (await makeKey("user", ["notes:read", "notes:write", "notes:send"])).token;
    await stubAgentWebhook(async () => new Response("fail", { status: 500 }));

    const note = await createDraft(token, { body: "failure note" });
    // call dispatchOutboundWebhook directly with zero retry delays
    const envNote = await getNote(env.DB, note.id);
    expect(envNote).toBeTruthy();
    const ctx = createExecutionContext();

    await import("../src/worker/webhook").then(
      async ({ dispatchOutboundWebhook }) =>
        await dispatchOutboundWebhook(
          env,
          ctx,
          envNote!,
          [],
          "https://example.com",
          { delaysMs: [0, 0, 0] }
        )
    );

    const updated = await getNote(env.DB, note.id);
    expect(updated?.status).toBe("error");
    const messages = await listMessages(env.DB, note.id, { limit: 10 });
    expect(messages.data.some((m) => m.role === "system")).toBe(true);
  });

  it("inbound /webhooks/agent", async () => {
    const userKey = await makeKey("user", ["notes:read", "notes:write"]);
    const serviceKey = await makeKey("service", ["messages:write"]);

    const note = await createDraft(userKey.token, { body: "inbound target" });
    await env.DB.prepare("UPDATE notes SET status = ?, sent_at = ? WHERE id = ?")
      .bind("queued", new Date().toISOString(), note.id)
      .run();

    // no auth -> 401
    const noAuth = await api("/webhooks/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note_id: note.id, body: "hi" }),
    });
    expect(noAuth.status).toBe(401);

    // user key -> 403
    const userRes = await api(
      "/webhooks/agent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_id: note.id, body: "hi" }),
      },
      userKey.token
    );
    expect(userRes.status).toBe(403);

    // valid service key, first message
    const svcBody = { note_id: note.id, body: "agent reply", client_message_id: "c1" };
    const okRes = await api(
      "/webhooks/agent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(svcBody),
      },
      serviceKey.token
    );
    expect(okRes.status).toBe(201);
    const okJson = await okRes.json();
    expect(okJson.note_id ?? okJson.id).toBeTruthy();

    // duplicate client_message_id -> same (no extra message)
    const dupRes = await api(
      "/webhooks/agent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(svcBody),
      },
      serviceKey.token
    );
    expect(dupRes.status).toBe(201);
    const msgs = await listMessages(env.DB, note.id, { limit: 20 });
    expect(msgs.data.filter((m) => m.client_message_id === "c1").length).toBe(1);

    // note now done
    const afterNote = await getNote(env.DB, note.id);
    expect(afterNote?.status).toBe("done");
    expect(msgs.data.some((m) => m.role === "agent")).toBe(true);

    // nonexistent note -> 404
    const noNote = await api(
      "/webhooks/agent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_id: "01HZXNOTE00000000000000000", body: "x" }),
      },
      serviceKey.token
    );
    expect(noNote.status).toBe(404);

    // draft note -> 409
    const draftNote = await createDraft(userKey.token, { body: "draft for webhook" });
    const draftRes = await api(
      "/webhooks/agent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_id: draftNote.id, body: "x" }),
      },
      serviceKey.token
    );
    expect(draftRes.status).toBe(409);

    // HMAC auth without Bearer accepted
    const hmacNote = await createDraft(userKey.token, { body: "hmac target" });
    await env.DB.prepare("UPDATE notes SET status = ?, sent_at = ? WHERE id = ?")
      .bind("queued", new Date().toISOString(), hmacNote.id)
      .run();
    const secret = "test-webhook-secret";
    const rawBody = JSON.stringify({ note_id: hmacNote.id, body: "hmac reply" });
    const sig = await import("../src/worker/crypto").then(({ signWebhook }) =>
      signWebhook(secret, rawBody)
    );
    const hmacRes = await api("/webhooks/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Webhook-Signature": sig },
      body: rawBody,
    });
    expect(hmacRes.status).toBe(201);
  });

  it("message creation restrictions", async () => {
    const userKey = await makeKey("user", ["notes:read", "notes:write"]);
    const svcKey = await makeKey("service", ["messages:write"]);

    const note = await createDraft(userKey.token, { body: "msg rules" });

    // user can create role=user
    const userMsgRes = await api(
      "/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_id: note.id, role: "user", body: "hello user" }),
      },
      userKey.token
    );
    expect(userMsgRes.status).toBe(201);

    // user cannot create role=agent
    const badRoleRes = await api(
      "/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_id: note.id, role: "agent", body: "bad" }),
      },
      userKey.token
    );
    expect(badRoleRes.status).toBe(403);

    // service can create role=agent
    const svcMsgRes = await api(
      "/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note_id: note.id, role: "agent", body: "agent hello" }),
      },
      svcKey.token
    );
    expect(svcMsgRes.status).toBe(201);
    const svcMsg = await svcMsgRes.json<Message>();
    expect(svcMsg.role).toBe("agent");
  });

  it("stream emits note.created", async () => {
    const token = (await makeKey("user", ["notes:read", "notes:write"])).token;
    const streamCtrl = new AbortController();
    const streamRes = await api("/stream", { signal: streamCtrl.signal }, token);
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = streamRes.body!.getReader();
    const decoder = new TextDecoder();
    let sawEvent = false;

    // Start note creation in background
    const notePromise = api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "sse note" }),
      },
      token
    );

    const deadline = Date.now() + 3000;
    const timeoutId = setTimeout(() => streamCtrl.abort(), 3000);
    try {
      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (text.includes("note.created")) {
          sawEvent = true;
          break;
        }
      }
    } catch (e) {
      if (!streamCtrl.signal.aborted) throw e;
    } finally {
      clearTimeout(timeoutId);
      reader.cancel().catch(() => {});
    }

    expect(sawEvent).toBe(true);
    const noteRes = await notePromise;
    expect(noteRes.status).toBe(201);
  });

  it("rate limits repeated sends on same path", async () => {
    const token = (await makeKey("user", ["notes:read", "notes:write", "notes:send"])).token;
    await stubAgentWebhook(async () => new Response("ok", { status: 200 }));
    const note = await createDraft(token, { body: "rate limit note" });

    let saw429 = false;
    for (let i = 0; i < 15; i++) {
      const res = await api(`/notes/${note.id}/send`, { method: "POST" }, token);
      if (res.status === 429) {
        saw429 = true;
        expect(res.headers.get("retry-after")).toBeTruthy();
        break;
      }
    }
    expect(saw429).toBe(true);
  });
});
