import { Hono } from 'hono';
import { app as apiRoutes } from './routes';
import { stubAgent } from './stub';
import { verifyWebhookSignature } from './crypto';
import { ApiError } from './errors';
import type { Env } from './types';

export { NoteHub } from './hub';

const app = new Hono<{ Bindings: Env }>();

app.route('/api/v1', apiRoutes);

app.post('/stub/agent', async (c) => {
  const secret = c.env.AGENT_WEBHOOK_SECRET;
  const signature = c.req.header('X-Webhook-Signature') ?? '';
  const rawBody = await c.req.text();

  if (!secret) {
    throw new ApiError(500, 'webhook_not_configured', 'Stub agent HMAC secret missing');
  }

  let valid = false;
  try {
    valid = await verifyWebhookSignature(secret, signature, rawBody);
  } catch {
    valid = false;
  }

  if (!valid) {
    throw new ApiError(401, 'invalid_signature', 'Invalid signature');
  }

  await stubAgent(c.env, c.executionCtx, rawBody, signature);
  return c.json({ status: 'accepted' }, 202);
});

app.onError((err, c) => {
  if (err instanceof ApiError) {
    return c.json(err.toProblem(), err.status);
  }
  console.error('Unhandled error:', err);
  return c.json({ type: 'about:blank', title: 'Internal server error', status: 500 }, 500);
});

export default {
  fetch: app.fetch,
};
