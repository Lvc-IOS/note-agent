import { useEffect, useRef } from 'react';
import type { ApiClient, Message, Note } from './api';
import { IconBack } from './ui/icons';
import { StatusChip } from './ui/StatusChip';
import { noteTitle, relativeTime } from './ui/time';

const WORKING_STATUSES = new Set(['queued', 'processing']);

interface ThreadProps {
  client: ApiClient;
  note: Note | undefined;
  messages: Message[];
  loading: boolean;
  onBack: () => void;
  onMessagesFetched: (messages: Message[]) => void;
  open: boolean;
}

export default function Thread({
  client,
  note,
  messages,
  loading,
  onBack,
  onMessagesFetched,
  open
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
    const el = bottomRef.current;
    if (!el) return;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, loading]);

  if (!note) {
    return (
      <div className="thread" data-open={open}>
        <header className="thread__header">
          <button type="button" className="icon-btn" aria-label="Indietro" onClick={onBack}>
            <IconBack size={24} />
          </button>
          <div className="thread__meta">
            <div className="thread__title">Nota non trovata</div>
          </div>
        </header>
        <div className="thread__body">
          <div className="bubble" data-role="system">
            <div className="bubble__body">Nota non trovata</div>
          </div>
        </div>
      </div>
    );
  }

  const title = noteTitle(note);
  const isWorking = WORKING_STATUSES.has(note.status);

  return (
    <div className="thread" data-open={open}>
      <header className="thread__header">
        <button type="button" className="icon-btn" aria-label="Indietro" onClick={onBack}>
          <IconBack size={24} />
        </button>
        <div className="thread__meta">
          <div className="thread__title">{title}</div>
          <StatusChip status={note.status} />
        </div>
      </header>

      <div className="thread__body">
        {loading ? (
          <div className="thread__skeleton" aria-busy="true" aria-live="polite">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="skeleton skeleton--bubble" />
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="empty">
            <div className="empty__art">🙂</div>
            <div className="empty__title">Nessun messaggio</div>
            <div className="empty__text">La conversazione apparirà qui.</div>
          </div>
        ) : (
          <>
            {messages.map((message) => {
              const role = message.role === 'user' ? 'user' : message.role === 'agent' ? 'agent' : 'system';
              return (
                <div key={message.id} className="bubble" data-role={role}>
                  <div className="bubble__body">{message.body}</div>
                  <div className="bubble__meta">
                    <span>{role === 'user' ? 'TU' : role === 'agent' ? 'AGENTE' : 'SISTEMA'}</span>
                    <span>{relativeTime(message.created_at)}</span>
                  </div>
                </div>
              );
            })}
            {isWorking && (
              <div className="typing" data-status={note.status} aria-label="L'agente sta scrivendo">
                <span className="typing__dot" />
                <span className="typing__dot" />
                <span className="typing__dot" />
                <span className="typing__label">L'AGENTE STA SCRIVENDO</span>
              </div>
            )}
            {note.status === 'error' && note.error_message && (
              <div className="bubble" data-role="system">
                <div className="bubble__body">{note.error_message}</div>
                <div className="bubble__meta">
                  <span>ERRORE</span>
                </div>
              </div>
            )}
          </>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
