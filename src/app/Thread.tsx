import { useEffect, useRef } from 'react';
import type { ApiClient, Message, Note } from './api';

const WORKING_STATUSES = new Set(['queued', 'processing']);

interface ThreadProps {
  client: ApiClient;
  note: Note | undefined;
  messages: Message[];
  loading: boolean;
  onBack: () => void;
  onMessagesFetched: (messages: Message[]) => void;
}

export default function Thread({
  client,
  note,
  messages,
  loading,
  onBack,
  onMessagesFetched
}: ThreadProps) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!note) return;
    let cancelled = false;

    client.getNote(note.id)
      .then((detail) => {
        if (!cancelled) {
          onMessagesFetched(detail.messages);
        }
      })
      .catch(() => {
        // se fallisce il caricamento del dettaglio lascia l'elenco vuoto
      });

    return () => {
      cancelled = true;
    };
  }, [client, note?.id, onMessagesFetched]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  if (!note) {
    return (
      <div className="thread-screen">
        <button type="button" className="back-button" onClick={onBack}>Indietro</button>
        <div className="notes-empty">Nota non trovata</div>
      </div>
    );
  }

  const title = note.title?.trim() || 'Senza titolo';
  const statusLabel = {
    draft: 'Bozza',
    queued: 'In coda',
    processing: 'In elaborazione',
    done: 'Completata',
    error: 'Errore'
  }[note.status];

  return (
    <div className="thread-screen">
      <header className="thread-header">
        <button type="button" className="back-button" onClick={onBack}>Indietro</button>
        <div className="thread-meta">
          <span className="thread-title">{title}</span>
          <span className={`status-chip status-${note.status}`}>{statusLabel}</span>
        </div>
        {WORKING_STATUSES.has(note.status) && (
          <div className="thread-working">L'agente sta lavorando...</div>
        )}
      </header>

      <div className="message-list">
        {loading ? (
          <div className="thread-loading">Caricamento…</div>
        ) : messages.length === 0 ? (
          <div className="thread-empty">Nessun messaggio</div>
        ) : (
          messages.map((message) => {
            const roleClass =
              message.role === 'user' ? 'user' :
              message.role === 'agent' ? 'agent' : 'system';

            return (
              <div key={message.id} className={`message message-${roleClass}`}>
                <div className="message-bubble">{message.body}</div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
