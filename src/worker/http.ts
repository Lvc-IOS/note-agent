import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { ApiError, problemResponse } from './errors';
import { checkRateLimit } from './ratelimit';
import * as repo from './repo';
import type { Env, AuthInfo } from './types';

export type AppEnv = { Bindings: Env; Variables: { auth: AuthInfo } };

export const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function problem(
  status: number,
  code: string,
  title: string,
  detail?: string,
  extraHeaders?: Record<string, string>
): Response {
  const error = new ApiError(status, code, title, detail);
  const response = problemResponse(error);

  const headers = new Headers(response.headers);
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }

  return new Response(JSON.stringify(error.toProblem()), {
    status,
    headers,
  });
}

export function json(
  body: unknown,
  status = 200,
  headers?: Record<string, string>
): Response {
  const allHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...headers,
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: allHeaders,
  });
}

export async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (text.length > 65536) {
    throw new ApiError(413, 'payload_too_large', 'Request body exceeds 65536 bytes');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Invalid JSON body');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ApiError(400, 'invalid_request', 'Body must be an object');
  }

  return parsed as Record<string, unknown>;
}

export function validateBody(v: unknown, required: boolean): string | undefined {
  if (v === undefined || v === null) {
    if (required) throw new ApiError(400, 'invalid_request', 'body is required');
    return undefined;
  }

  if (typeof v !== 'string') {
    throw new ApiError(400, 'invalid_request', 'body must be a string');
  }

  if (v.length > 16384) {
    throw new ApiError(413, 'payload_too_large', 'Body exceeds 16384 characters');
  }

  if (v.length === 0) {
    throw new ApiError(400, 'invalid_request', 'body must not be empty');
  }

  return v;
}

export const rateLimit = async (
  c: Context<AppEnv>,
  next: () => Promise<void>
): Promise<void | Response> => {
  const auth = c.get('auth');
  const decision = checkRateLimit(auth.id, c.req.method, c.req.path);

  if (decision.limited) {
    const retryAfter = decision.retryAfter ?? 60;
    return problem(
      429,
      'rate_limited',
      'Too many requests',
      `Retry after ${retryAfter}`,
      { 'Retry-After': String(retryAfter) }
    );
  }

  await next();
};

export async function withIdempotency(
  c: Context<AppEnv>,
  handler: () => Promise<Response>
): Promise<Response> {
  const auth = c.get('auth');
  const keyHeader = c.req.header('Idempotency-Key');

  if (!keyHeader) return handler();

  const key = keyHeader.trim();
  if (key.length === 0) {
    throw new ApiError(400, 'invalid_request', 'Idempotency-Key must not be empty');
  }
  if (key.length > 100) {
    throw new ApiError(400, 'invalid_request', 'Idempotency-Key exceeds 100 characters');
  }

  const path = c.req.path;
  const existing = await repo.getIdempotencyRecord(c.env.DB, auth.id, key, path);
  if (existing) {
    return new Response(existing.body, {
      status: existing.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const response = await handler();

  if (response.status >= 200 && response.status < 300) {
    const body = await response.clone().text();
    await repo.putIdempotencyRecord(c.env.DB, auth.id, key, path, response.status, body);
  }

  return response;
}

export function corsMiddleware() {
  return cors({
    origin: (origin, c) => {
      const allowed = c.env.CORS_ORIGINS?.split(',').map((s: string) => s.trim()) ?? [];
      if (allowed.length === 0 || allowed.includes('*') || allowed.includes(origin)) {
        return origin;
      }
      return '';
    },
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'Last-Event-ID'],
    exposeHeaders: ['Retry-After'],
    credentials: false,
  });
}
