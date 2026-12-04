import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { ApiClient } from './api';
import { pullDistance, pullProgress, shouldSend } from './pull';
import { kvDel, kvGet, kvSet } from './storage';

const DRAFT_BODY_KEY = 'composer.draft.body';
const DRAFT_ID_KEY = 'composer.draft.idempotencyKey';

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function Composer({ client, onSent }: { client: ApiClient; onSent: () => void }) {
  const [draft, setDraft] = useState('');
  const [distance, setDistance] = useState(0);
  const [pulling, setPulling] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(true);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const startYRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const distanceRef = useRef(0);
  const draftKeyRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<number | undefined>(undefined);
  const sentTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [body, key] = await Promise.all([kvGet(DRAFT_BODY_KEY), kvGet(DRAFT_ID_KEY)]);
        if (cancelled) return;
        if (body !== null) setDraft(body);
        if (key !== null) {
          draftKeyRef.current = key;
        } else {
          draftKeyRef.current = generateIdempotencyKey();
        }
      } catch {
        if (!draftKeyRef.current) draftKeyRef.current = generateIdempotencyKey();
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  useEffect(() => {
    if (loading) return;

    if (debounceTimerRef.current !== undefined) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = undefined;
    }

    debounceTimerRef.current = window.setTimeout(async () => {
      if (!draftKeyRef.current) {
        draftKeyRef.current = generateIdempotencyKey();
      }
      try {
        if (draft.trim()) {
          await Promise.all([
            kvSet(DRAFT_BODY_KEY, draft),
            kvSet(DRAFT_ID_KEY, draftKeyRef.current)
          ]);
        } else {
          await Promise.all([
            kvDel(DRAFT_BODY_KEY),
            kvDel(DRAFT_ID_KEY)
          ]);
        }
      } catch {
        // ignore storage write errors
      }
    }, 400);

    return () => {
      if (debounceTimerRef.current !== undefined) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = undefined;
      }
    };
  }, [draft, loading]);

  useEffect(() => {
    return () => {
      if (sentTimerRef.current !== undefined) {
        window.clearTimeout(sentTimerRef.current);
      }
    };
  }, []);

  const sendNote = useCallback(async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    setSent(false);
    try {
      const key = draftKeyRef.current ?? generateIdempotencyKey();
      draftKeyRef.current = key;
      await client.createNote({ body, send: true }, key);
      setDraft('');
      draftKeyRef.current = null;
      await Promise.all([kvDel(DRAFT_BODY_KEY), kvDel(DRAFT_ID_KEY)]);
      setSent(true);
      onSent();
      if (sentTimerRef.current !== undefined) window.clearTimeout(sentTimerRef.current);
      sentTimerRef.current = window.setTimeout(() => setSent(false), 2000);
    } catch {
      setError("Nessuna rete: la nota e' salvata, riprova");
    } finally {
      setSending(false);
    }
  }, [draft, sending, client, onSent]);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    if (sending) return;
    e.preventDefault();
    startYRef.current = e.clientY;
    draggingRef.current = true;
    distanceRef.current = 0;
    setDistance(0);
    setPulling(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }, [sending]);

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current || startYRef.current === null || sending) return;
    e.preventDefault();
    const nextDistance = pullDistance(startYRef.current, e.clientY);
    const prevDistance = distanceRef.current;
    distanceRef.current = nextDistance;
    setDistance(nextDistance);
    if (!shouldSend(prevDistance) && shouldSend(nextDistance)) {
      navigator.vibrate?.(10);
    }
  }, [sending]);

  const handlePointerUp = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current || startYRef.current === null || sending) return;
    draggingRef.current = false;
    const finalDistance = pullDistance(startYRef.current, e.clientY);
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    startYRef.current = null;
    setPulling(false);
    if (shouldSend(finalDistance)) {
      setDistance(0);
      void sendNote();
    } else {
      setDistance(0);
    }
  }, [sending, sendNote]);

  const handlePointerCancel = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    startYRef.current = null;
    distanceRef.current = 0;
    setDistance(0);
    setPulling(false);
  }, []);

  const handleTextChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    setSent(false);
    setError(null);
    setDraft(e.target.value);
  }, []);

  const sendDisabled = !draft.trim() || sending;

  return (
    <div
      className={`composer-card${pulling ? ' is-pulling' : ''}`}
      style={{ transform: `translateY(${distance}px)` }}
    >
      <textarea
        ref={textareaRef}
        className="composer-textarea"
        value={draft}
        onChange={handleTextChange}
        placeholder="Scrivi una nota per l'agente..."
        aria-label="Testo della nota"
        disabled={sending}
      />
      <div className="composer-bottom">
        <div className="composer-pull-area">
          <button
            type="button"
            className="composer-pull-handle"
            aria-label="Trascina per inviare all'agente"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          >
            Trascina per inviare all'agente
          </button>
          <div className="composer-progress-track">
            <div
              className="composer-progress-fill"
              style={{ width: `${pullProgress(distance) * 100}%` }}
            />
          </div>
        </div>
        <button
          type="button"
          className="composer-send-button"
          disabled={sendDisabled}
          aria-label="Invia all'agente"
          onClick={() => void sendNote()}
        >
          Invia all'agente
        </button>
      </div>
      {error ? <div className="composer-error">{error}</div> : null}
      {sent ? <div className="composer-sent">Inviata</div> : null}
    </div>
  );
}
