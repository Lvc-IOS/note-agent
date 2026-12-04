type Bucket = { count: number; resetAt: number };

const generalBuckets = new Map<string, Bucket>();
const sendBuckets = new Map<string, Bucket>();

export interface RateLimitDecision {
  limited: boolean;
  retryAfter?: number;
}

function bump(
  map: Map<string, Bucket>,
  token: string,
  now: number,
  limit: number,
  windowMs: number
): RateLimitDecision {
  const current = map.get(token);

  if (!current || now >= current.resetAt) {
    map.set(token, { count: 1, resetAt: now + windowMs });
    return { limited: false };
  }

  if (current.count >= limit) {
    return {
      limited: true,
      retryAfter: Math.ceil((current.resetAt - now) / 1000),
    };
  }

  current.count += 1;
  return { limited: false };
}

export function checkRateLimit(
  token: string,
  method: string,
  path: string,
  now = Date.now()
): RateLimitDecision {
  const general = bump(generalBuckets, token, now, 60, 60_000);
  if (general.limited) return general;

  const isSend = method === 'POST' && /^\/api\/v1\/notes\/[^/]+\/send$/.test(path);
  if (isSend) {
    return bump(sendBuckets, token, now, 10, 60_000);
  }

  return { limited: false };
}
