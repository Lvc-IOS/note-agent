-- Note Agent - initial schema

CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  title TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  completed_at TEXT,
  deleted_at TEXT
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  client_message_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  FOREIGN KEY (note_id) REFERENCES notes(id)
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE UNIQUE INDEX idx_api_keys_hash ON api_keys(hash);

CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  event_id TEXT,
  url_host TEXT,
  status_code INTEGER,
  attempt INTEGER,
  next_retry_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  token_id TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER,
  response_body TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (key, token_id, path)
);

CREATE INDEX idx_notes_updated_at_id ON notes(updated_at, id);
CREATE INDEX idx_messages_note_id_id ON messages(note_id, id);
