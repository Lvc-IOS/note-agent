import { describe, it, expect } from "vitest";
import { env } from "cloudflare:test";
import { makeKey, api } from "./helpers";
import { sha256Hex } from "../src/worker/crypto";

describe("API notes auth, CRUD, idempotency", () => {
  it("GET /health no auth", async () => {
    const res = await api("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("ok");
  });

  it("auth failures", async () => {
    // missing bearer token
    const noToken = await api("/notes");
    expect(noToken.status).toBe(401);
    expect(noToken.headers.get("content-type")).toContain(
      "application/problem+json"
    );
    const noTokenBody = (await noToken.json()) as any;
    expect(noTokenBody).toHaveProperty("code");

    // invented token
    const invalid = await api("/notes", {}, "nta_invalid_token_123");
    expect(invalid.status).toBe(401);

    // revoked token
    const { token } = await makeKey("user");
    const hash = await sha256Hex(token);
    await env.DB.prepare(
      "UPDATE api_keys SET revoked_at = ? WHERE hash = ?"
    )
      .bind(new Date().toISOString(), hash)
      .run();
    const revoked = await api("/notes", {}, token);
    expect(revoked.status).toBe(401);

    // service key default scopes missing notes:write on POST /notes
    const service = await makeKey("service");
    const serviceRes = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "test" }),
      },
      service.token
    );
    expect(serviceRes.status).toBe(403);
  });

  it("CRUD and edge cases", async () => {
    const { token } = await makeKey("user");

    // create
    const createRes = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "ciao" }),
      },
      token
    );
    expect(createRes.status).toBe(201);
    const note = (await createRes.json()) as any;
    expect(note.status).toBe("draft");
    expect(note.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const noteId = note.id;

    // list contains the note
    const listRes = await api("/notes", {}, token);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as any;
    expect(Array.isArray(list.data)).toBe(true);
    expect(list.data.some((n: any) => n.id === noteId)).toBe(true);

    // get detail with empty messages
    const getRes = await api(`/notes/${noteId}`, {}, token);
    expect(getRes.status).toBe(200);
    const detail = (await getRes.json()) as any;
    expect(detail.messages).toEqual([]);

    // update body
    const updateRes = await api(
      `/notes/${noteId}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "ciao2" }),
      },
      token
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as any;
    expect(updated.body).toBe("ciao2");

    // delete
    const delRes = await api(`/notes/${noteId}`, { method: "DELETE" }, token);
    expect(delRes.status).toBe(204);
    const getAfterDel = await api(`/notes/${noteId}`, {}, token);
    expect(getAfterDel.status).toBe(404);

    // body too large -> 413
    const largeBody = "a".repeat(16385);
    const largeRes = await api(
      "/notes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: largeBody }),
      },
      token
    );
    expect(largeRes.status).toBe(413);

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

    // non-ULID id -> 404
    const badIdRes = await api("/notes/not-a-ulid", {}, token);
    expect(badIdRes.status).toBe(404);
  });

  it("filter status=draft and pagination", async () => {
    const { token } = await makeKey("user");

    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await api(
        "/notes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: `pager ${i}` }),
        },
        token
      );
      expect(res.status).toBe(201);
      const json = (await res.json()) as any;
      ids.push(json.id);
    }

    // filter
    const filterRes = await api("/notes?status=draft", {}, token);
    expect(filterRes.status).toBe(200);
    const filterBody = (await filterRes.json()) as any;
    expect(filterBody.data.every((n: any) => n.status === "draft")).toBe(true);

    // pagination limit=1
    const page1Res = await api("/notes?limit=1", {}, token);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as any;
    expect(page1.data.length).toBe(1);
    expect(page1.has_more).toBe(true);
    expect(typeof page1.next_cursor).toBe("string");
    expect(page1.next_cursor.length).toBeGreaterThan(0);

    const page2Res = await api(
      `/notes?limit=1&cursor=${encodeURIComponent(page1.next_cursor)}`,
      {},
      token
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as any;
    expect(page2.data.length).toBe(1);
    expect(page2.data[0].id).not.toBe(page1.data[0].id);
  });

  it("idempotency with Idempotency-Key", async () => {
    const { token } = await makeKey("user");
    const idemKey = crypto.randomUUID();

    const first = await api(
      "/notes",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({ body: "idem" }),
      },
      token
    );
    expect(first.status).toBe(201);
    const firstNote = (await first.json()) as any;
    const noteId = firstNote.id;

    const second = await api(
      "/notes",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({ body: "idem" }),
      },
      token
    );
    expect(second.status).toBe(201);
    const secondNote = (await second.json()) as any;
    expect(secondNote.id).toBe(noteId);

    const row = await env.DB.prepare(
      "SELECT COUNT(*) as cnt FROM notes WHERE id = ?"
    )
      .bind(noteId)
      .first<{ cnt: number }>();

    expect(row).not.toBeNull();
    expect(row!.cnt).toBe(1);
  });
});
