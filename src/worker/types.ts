export interface Env {
  DB: D1Database;
  NOTE_HUB: DurableObjectNamespace;
  ASSETS: Fetcher;
  AGENT_WEBHOOK_URL?: string;
  AGENT_WEBHOOK_SECRET?: string;
  STUB_AGENT?: string;
  CORS_ORIGINS?: string;
}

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

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  kind: 'user' | 'service';
  scopes: string[];
  created_at: string;
  last_used_at?: string | null;
  revoked_at?: string | null;
}

export interface AuthInfo {
  id: string;
  kind: 'user' | 'service';
  scopes: string[];
}

export interface ProblemDetail {
  type: 'about:blank';
  title: string;
  status: number;
  detail?: string;
  code?: string;
}
