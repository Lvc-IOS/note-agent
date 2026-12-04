import { Hono } from 'hono';
import { ApiError, problemResponse } from './errors';
import { authMiddleware, requireScope } from './auth';
import { corsMiddleware, problem, type AppEnv } from './http';
import { notesRoutes } from './routes-notes';
import { messagesRoutes } from './routes-messages';
import { agentRoutes } from './routes-agent';

export const app = new Hono<AppEnv>();

app.use('*', corsMiddleware());

app.onError((err, c) => {
  if (err instanceof ApiError) {
    return problemResponse(err);
  }
  // Log only the error message, never tokens or secrets.
  console.error('Unhandled error:', err.message);
  return problem(500, 'internal_error', 'Internal server error');
});

app.notFound((c) => problem(404, 'not_found', 'Not found'));

app.get('/health', (c) => {
  return c.json({ status: 'ok', time: new Date().toISOString() });
});

app.route('/notes', notesRoutes);
app.route('/messages', messagesRoutes);
app.route('/webhooks', agentRoutes);

app.get('/stream', authMiddleware, requireScope('notes:read'), async (c) => {
  const cursor = c.req.query('cursor') ?? c.req.header('Last-Event-ID');
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);

  const targetUrl = `http://note-hub/subscribe${query.toString() ? `?${query.toString()}` : ''}`;
  const doNamespace = c.env.NOTE_HUB;
  const doStub = doNamespace.get(doNamespace.idFromName('main'));

  const response = await doStub.fetch(targetUrl, {
    method: 'GET',
    headers: cursor ? { 'Last-Event-ID': cursor } : {},
  });

  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-cache');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});
