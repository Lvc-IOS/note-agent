import { env, SELF } from "cloudflare:test";
import { sha256Hex } from "../src/worker/crypto";

export type KeyKind = "user" | "service";

function randomToken(prefix: "nta_" | "nts_"): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return prefix + Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function makeKey(
  kind: KeyKind,
  scopes: string[] = kind === "user"
    ? ["notes:read", "notes:write", "notes:send"]
    : ["messages:write"]
): Promise<{ token: string; headers: { Authorization: string } }> {
  const token = randomToken(kind === "user" ? "nta_" : "nts_");
  const keyHash = await sha256Hex(token);
  const id = crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO api_keys (id, key_hash, kind, scopes, revoked_at, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`
  )
    .bind(id, keyHash, kind, JSON.stringify(scopes), now)
    .run();

  return { token, headers: { Authorization: `Bearer ${token}` } };
}

export async function api(
  path: string,
  init: RequestInit = {},
  token?: string
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  return SELF.fetch(`https://example.com/api/v1${path}`, {
    ...init,
    headers,
  });
}
