export type NoteStatus = 'draft' | 'queued' | 'processing' | 'done' | 'error';
export type NoteSource = 'pwa' | 'tray' | 'api';
export type MessageRole = 'user' | 'agent' | 'system';

export interface Note {
  id: string;
  title: string | null;
  body: string;
  status: NoteStatus;
  source: NoteSource;
  error_code?: string | null;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
  sent_at?: string | null;
  completed_at?: string | null;
}

export interface Message {
  id: string;
  note_id: string;
  role: MessageRole;
  body: string;
  client_message_id?: string | null;
  created_at: string;
}

export interface NoteDetail extends Note {
  messages: Message[];
}

export interface NoteList {
  data: Note[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface StreamEvent {
  id?: string;
  type: 'note.created' | 'note.updated' | 'message.created' | 'heartbeat';
  at?: string;
  note_id?: string;
  note?: Note;
  message?: Message;
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly title: string,
    detail?: string
  ) {
    super(detail ?? title);
    this.name = 'ApiClientError';
  }
}

export class ApiClient {
  readonly baseUrl: string;
  readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = (baseUrl || '/api/v1').replace(/\/$/, '');
    this.token = token;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.token}`);
    if (init.body) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });

    if (!res.ok) {
      let code = 'unknown';
      let title = 'Request error';
      let detail: string | undefined;

      const text = await res.text();
      try {
        const problem = JSON.parse(text) as { code?: string; title?: string; detail?: string };
        if (problem.code) code = problem.code;
        if (problem.title) title = problem.title;
        if (problem.detail) detail = problem.detail;
      } catch {
        // ignore non-JSON error bodies
      }
      throw new ApiClientError(res.status, code, title, detail);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      return (await res.text()) as unknown as T;
    }

    return (await res.json()) as T;
  }

  private buildQuery(params: Record<string, string | number | undefined>): string {
    const usp = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        usp.set(key, String(value));
      }
    }
    const qs = usp.toString();
    return qs ? `?${qs}` : '';
  }

  health(): Promise<{ status: 'ok'; time: string }> {
    return this.request('/health');
  }

  listNotes(opts: { since?: string; cursor?: string; limit?: number } = {}): Promise<NoteList> {
    const query = this.buildQuery({
      since: opts.since,
      cursor: opts.cursor,
      limit: opts.limit
    });
    return this.request<NoteList>(`/notes${query}`);
  }

  createNote(
    payload: { body: string; title?: string; source?: NoteSource; send?: boolean },
    idempotencyKey?: string
  ): Promise<Note> {
    const body = JSON.stringify({
      body: payload.body,
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      source: payload.source ?? 'pwa',
      ...(payload.send !== undefined ? { send: payload.send } : {})
    });
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    return this.request<Note>('/notes', { method: 'POST', body, headers });
  }

  getNote(id: string): Promise<NoteDetail> {
    return this.request<NoteDetail>(`/notes/${encodeURIComponent(id)}`);
  }

  updateNote(id: string, patch: { title?: string; body?: string }): Promise<Note> {
    const bodyObj: Record<string, string> = {};
    if ('title' in patch) bodyObj.title = patch.title ?? '';
    if ('body' in patch) bodyObj.body = patch.body ?? '';
    return this.request<Note>(`/notes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(bodyObj)
    });
  }

  deleteNote(id: string): Promise<void> {
    return this.request<void>(`/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  sendNote(id: string, idempotencyKey?: string): Promise<Note> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    return this.request<Note>(`/notes/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      headers
    });
  }
}
