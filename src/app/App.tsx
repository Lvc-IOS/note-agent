import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiClient, Note, Message } from './api';
import { kvGet, kvSet } from './storage';
import { openStream } from './stream';
import NoteList from './NoteList';
import Thread from './Thread';
import { Composer } from './Composer';
import { ToastProvider, useToast } from './ui/Toast';
import { useTheme } from './ui/theme';
import { IconAuto, IconSun, IconMoon } from './ui/icons';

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
      <form className="setup__card" onSubmit={handleSubmit}>
        <img className="setup__logo" src="/icon-192.png" alt="" width="64" height="64" />
        <h1>Note Agent</h1>
        <p className="setup__text">Incolla il token per collegare il telefono all’agente.</p>
        <div className="field">
          <label htmlFor="token">Token</label>
          <input
            id="token"
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Inserisci il token"
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label htmlFor="apiBase">URL API (opzionale)</label>
          <input
            id="apiBase"
            type="url"
            value={apiBaseInput}
            onChange={(e) => setApiBaseInput(e.target.value)}
            placeholder="/api/v1"
            autoComplete="off"
          />
        </div>
        <button type="submit" className="btn-primary" disabled={!tokenInput.trim() || saving}>
          {saving ? 'Salvataggio...' : 'Salva'}
        </button>
      </form>
    </div>
  );
}

function AppInner() {
  const { push: pushToast } = useToast();
  const [theme, cycleTheme] = useTheme();

  const [token, setToken] = useState<string | null>(null);
  const [apiBase, setApiBase] = useState('/api/v1');
  const [notes, setNotes] = useState<Note[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<'live' | 'polling' | 'offline'>('offline');
  const [threadMessages, setThreadMessages] = useState<Message[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [threadOpen, setThreadOpen] = useState(false);

  const selectedNoteIdRef = useRef<string | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const errorToastShownRef = useRef(false);
  const threadCloseTimerRef = useRef<number | undefined>(undefined);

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

  const markNewNote = useCallback((id: string) => {
    setNewIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    window.setTimeout(() => {
      setNewIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, 2500);
  }, []);

  const loadNotes = useCallback(async () => {
    if (!client) return;
    try {
      const result = await client.listNotes({ limit: 100 });
      setNotes(result.data.slice().sort(sortNotesByDate));
      setLoading(false);
      errorToastShownRef.current = false;
    } catch {
      setLoading(false);
      if (!errorToastShownRef.current) {
        pushToast('error', 'Errore di rete: impossibile caricare le note');
        errorToastShownRef.current = true;
      }
    }
  }, [client, pushToast]);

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
          markNewNote(event.note.id);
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
  }, [client, upsertNote, appendMessage, markNewNote]);

  useEffect(() => {
    selectedNoteIdRef.current = selectedNoteId;
  }, [selectedNoteId]);

  useEffect(() => {
    const dock = dockRef.current;
    const screen = screenRef.current;
    if (!dock || !screen) return;

    const update = () => {
      screen.style.setProperty('--dock-h', `${dock.offsetHeight}px`);
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [token]);

  const openNote = useCallback((id: string) => {
    if (threadCloseTimerRef.current !== undefined) {
      window.clearTimeout(threadCloseTimerRef.current);
      threadCloseTimerRef.current = undefined;
    }
    setSelectedNoteId(id);
    setThreadOpen(true);
    setThreadMessages([]);
    setThreadLoading(true);
    try {
      window.history.pushState({ note: id }, '', `#note-${id}`);
    } catch {
      // history non disponibile
    }
  }, []);

  const closeThread = useCallback(() => {
    if (threadCloseTimerRef.current !== undefined) {
      window.clearTimeout(threadCloseTimerRef.current);
      threadCloseTimerRef.current = undefined;
    }
    setThreadOpen(false);
    threadCloseTimerRef.current = window.setTimeout(() => {
      setSelectedNoteId(null);
      setThreadMessages([]);
      setThreadLoading(false);
      threadCloseTimerRef.current = undefined;
    }, 280);
  }, []);

  useEffect(() => {
    const onPop = () => {
      closeThread();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (threadCloseTimerRef.current !== undefined) {
        window.clearTimeout(threadCloseTimerRef.current);
      }
    };
  }, [closeThread]);

  const handleMessagesFetched = useCallback((messages: Message[]) => {
    setThreadMessages((prev) => {
      const map = new Map<string, Message>();
      for (const m of prev) map.set(m.id, m);
      for (const m of messages) map.set(m.id, m);
      return Array.from(map.values()).sort(sortMessagesByDate);
    });
    setThreadLoading(false);
  }, []);

  const handleComposerSent = useCallback(
    (note?: Note) => {
      if (note) {
        upsertNote(note);
        markNewNote(note.id);
      } else {
        void loadNotes();
      }
      const screen = screenRef.current;
      if (screen) {
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        screen.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    },
    [upsertNote, markNewNote, loadNotes]
  );

  if (!token) {
    return <Setup onSaved={(t, b) => { setToken(t); setApiBase(b); }} />;
  }

  if (!client) {
    return <Setup onSaved={(t, b) => { setToken(t); setApiBase(b); }} />;
  }

  const selectedNote = notes.find((n) => n.id === selectedNoteId) ?? undefined;
  const themeLabel = theme === 'dark' ? 'Scuro' : theme === 'light' ? 'Chiaro' : 'Sistema';
  const ThemeIcon = theme === 'dark' ? IconMoon : theme === 'light' ? IconSun : IconAuto;

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-header__title">
          <h1>Note</h1>
        </div>
        <div className="app-header__actions">
          <div className="live" data-state={streamState}>
            <span className="live__dot" />
            <span className="live__label">
              {streamState === 'live' ? 'LIVE' : streamState === 'polling' ? 'POLLING' : 'OFFLINE'}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Tema: ${themeLabel}`}
            onClick={cycleTheme}
          >
            <ThemeIcon size={20} />
          </button>
        </div>
      </header>

      <main className="main-view">
        <div className="screen" ref={screenRef}>
          <NoteList notes={notes} loading={loading} newIds={newIds} onSelect={openNote} />
        </div>
        <div className="dock" ref={dockRef}>
          <Composer client={client} onSent={handleComposerSent} />
        </div>
      </main>

      {selectedNoteId && (
        <Thread
          open={threadOpen}
          client={client}
          note={selectedNote}
          messages={threadMessages}
          loading={threadLoading}
          onBack={() => window.history.back()}
          onMessagesFetched={handleMessagesFetched}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppInner />
    </ToastProvider>
  );
}
