import type { Context } from 'hono';
import { ApiError } from './errors';
import { sha256Hex } from './crypto';
import type { Env, AuthInfo } from './types';

const lastUsageUpdate = new Map<string, number>();

export async function authMiddleware(c: Context, next: () => Promise<void>): Promise<void> {
  const env = c.env as Env;
  const header = c.req.header('Authorization');

  if (!header || !header.startsWith('Bearer ')) {
    throw new ApiError(401, 'unauthorized', 'Missing bearer token', 'Provide Authorization: Bearer <token>');
  }

  const token = header.slice(7).trim();
  if (!token) {
    throw new ApiError(401, 'unauthorized', 'Empty bearer token', 'Bearer token is empty');
  }

  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(
    'SELECT id, kind, scopes, last_used_at FROM api_keys WHERE hash = ? AND revoked_at IS NULL LIMIT 1'
  )
    .bind(hash)
    .first<{ id: string; kind: string; scopes: string; last_used_at: string | null }>();

  if (!row) {
    throw new ApiError(401, 'unauthorized', 'Invalid token', 'Token not found or revoked');
  }

  const now = Date.now();
  const lastUpdate = lastUsageUpdate.get(token);
  if (!lastUpdate || now - lastUpdate > 60_000) {
    await env.DB.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')
      .bind(new Date(now).toISOString(), row.id)
      .run();
    lastUsageUpdate.set(token, now);
  }

  let scopes: string[] = [];
  try {
    scopes = JSON.parse(row.scopes) as string[];
  } catch {
    // keep default empty scopes
  }

  const auth: AuthInfo = {
    id: row.id,
    kind: row.kind as 'user' | 'service',
    scopes,
  };

  c.set('auth', auth);
  await next();
}

export function requireScope(scope: string) {
  return async (c: Context, next: () => Promise<void>) => {
    const auth = c.get('auth') as AuthInfo | undefined;
    if (!auth) {
      throw new ApiError(401, 'unauthorized', 'Missing authentication', 'Authentication required');
    }
    if (!auth.scopes.includes(scope)) {
      throw new ApiError(403, 'forbidden', 'Forbidden', `Missing required scope: ${scope}`);
    }
    await next();
  };
}
