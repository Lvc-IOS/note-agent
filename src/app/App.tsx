import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiClient, Note, Message } from './api';
import { kvGet, kvSet } from './storage';
import { openStream } from './stream';
import NoteList from './NoteList';
import Thread from './Thread';
import { Composer } from './Composer';

const TOKEN_KEY = 'note-agent:token';
const API_BASE_KEY = 'note-agent:apiBase';

function sortNotesByDate(a: Note, b: Note): number {
  return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
}

function sortMessagesByDate(a: Message, b: Message): number {
  return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
}

function Setup({ onSaved }: { onSaved: (token: string, apiBase: string) => void }) {
  const [tokenInput, setTokenInput] = useState('');
  const [apiBaseInput, setApiBaseInput] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const token = tokenInput.trim();
    if (!token) return;

    setSaving(true);
    const apiBase = apiBaseInput.trim() || '/api/v1';
    await kvSet(TOKEN_KEY, token);
    await kvSet(API_BASE_KEY, apiBase);
    onSaved(token, apiBase);
    setSaving(false);
  };

  return (
    <div className="setup">
      <form className="setup-card" onSubmit={handleSubmit}>
        <h1>Note Agent</h1>
        <label>
          Token
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Inserisci il token"
            autoComplete="off"
          />
        </label>
        <label>
          URL API (opzionale)
          <input
            type="url"
            value={apiBaseInput}
            onChange={(e) => setApiBaseInput(e.target.value)}
            placeholder="/api/v1"
            autoComplete="off"
          />
        </label>
        <button type="submit" disabled={!tokenInput.trim() || saving}>
          {saving ? 'Salvataggio...' : 'Salva'}
        </button>
      </form>
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [apiBase, setApiBase] = useState('/api/v1');
  const [notes, setNotes] = useState<Note[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<'live' | 'polling' | 'offline'>('offline');
  const [threadMessages, setThreadMessages] = useState<Message[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const selectedNoteIdRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const storedToken = await kvGet(TOKEN_KEY);
      const storedApiBase = await kvGet(API_BASE_KEY);
      if (cancelled) return;
      if (storedToken) {
        setToken(storedToken);
        setApiBase(storedApiBase || '/api/v1');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const client = useMemo(() => {
    if (!token) return null;
    return new ApiClient(apiBase || '/api/v1', token);
  }, [token, apiBase]);

  const loadNotes = useCallback(async () => {
    if (!client) return;
    try {
      const result = await client.listNotes({ limit: 100 });
      setNotes(result.data.slice().sort(sortNotesByDate));
    } catch {
      // mantieni i dati correnti
    }
  }, [client]);

  const upsertNote = useCallback((note: Note) => {
    setNotes((prev) => {
      const exists = prev.some((n) => n.id === note.id);
      const next = exists
        ? prev.map((n) => (n.id === note.id ? note : n))
        : [note, ...prev];
      return next.slice().sort(sortNotesByDate);
    });
  }, []);

  const appendMessage = useCallback((message: Message) => {
    setThreadMessages((prev) => {
      if (prev.some((m) => m.id === message.id)) return prev;
      return [...prev, message].sort(sortMessagesByDate);
    });
  }, []);

  useEffect(() => {
    if (client) {
      void loadNotes();
    }
  }, [client, loadNotes]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadNotes();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [loadNotes]);

  useEffect(() => {
    if (!client) return;
    const cleanup = openStream(
      client,
      (event) => {
        if (event.type === 'note.created' && event.note) {
          upsertNote(event.note);
        } else if (event.type === 'note.updated' && event.note) {
          upsertNote(event.note);
        } else if (event.type === 'message.created' && event.message) {
          if (selectedNoteIdRef.current && event.message.note_id === selectedNoteIdRef.current) {
            appendMessage(event.message);
          }
        }
      },
      (state) => setStreamState(state)
    );
    return cleanup;
  }, [client, upsertNote, appendMessage]);

  useEffect(() => {
    selectedNoteIdRef.current = selectedNoteId;
  }, [selectedNoteId]);

  const openNote = useCallback((id: string) => {
    setSelectedNoteId(id);
    setThreadMessages([]);
    setThreadLoading(true);
  }, []);

  const closeNote = useCallback(() => {
    setSelectedNoteId(null);
    setThreadMessages([]);
    setThreadLoading(false);
  }, []);

  const handleMessagesFetched = useCallback((messages: Message[]) => {
    setThreadMessages((prev) => {
      const map = new Map<string, Message>();
      for (const m of prev) map.set(m.id, m);
      for (const m of messages) map.set(m.id, m);
      return Array.from(map.values()).sort(sortMessagesByDate);
    });
    setThreadLoading(false);
  }, []);

  if (!token) {
    return <Setup onSaved={(t, b) => { setToken(t); setApiBase(b); }} />;
  }

  if (!client) {
    // token senza client possibile solo durante il primo render
    return <Setup onSaved={(t, b) => { setToken(t); setApiBase(b); }} />;
  }

  const selectedNote = notes.find((n) => n.id === selectedNoteId) ?? undefined;

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title">
          <h1>Note Agent</h1>
        </div>
        <div className={`stream-indicator stream-${streamState}`}>
          <span className="dot" />
          <span className="stream-label">{streamState}</span>
        </div>
      </header>

      {selectedNoteId ? (
        <Thread
          client={client}
          note={selectedNote}
          messages={threadMessages}
          loading={threadLoading}
          onBack={closeNote}
          onMessagesFetched={handleMessagesFetched}
        />
      ) : (
        <main className="main-view">
          <Composer client={client} onSent={() => { void loadNotes(); }} />
          <NoteList notes={notes} onSelect={openNote} />
        </main>
      )}
    </div>
  );
}
