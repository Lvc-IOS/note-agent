import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react';
import { ApiClientError, type ApiClient, type Note } from './api';
import { pullUpDistance, pullProgress, shouldSend } from './pull';
import { kvDel, kvGet, kvSet } from './storage';
import { haptic } from './ui/haptics';
import { useToast } from './ui/Toast';
import { IconChevronUp, IconSend } from './ui/icons';

const DRAFT_BODY_KEY = 'composer.draft.body';
const DRAFT_ID_KEY = 'composer.draft.idempotencyKey';
const MAX_BODY_LENGTH = 16384;
const LAUNCH_DURATION_MS = 420;
const SETTLE_DURATION_MS = 400;

type Phase = 'idle' | 'pulling' | 'armed' | 'launching' | 'sending';

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function Composer({ client, onSent }: { client: ApiClient; onSent: (note: Note) => void }) {
  const toast = useToast();

  const [draft, setDraft] = useState('');
  const [phase, setPhaseState] = useState<Phase>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const composerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLButtonElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const startYRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const distanceRef = useRef(0);
  const draftKeyRef = useRef<string | null>(null);
  const didHapticTickRef = useRef(false);
  const busyRef = useRef(false);
  const phaseRef = useRef<Phase>('idle');

  const debounceTimerRef = useRef<number | undefined>(undefined);
  const rafRef = useRef<number | null>(null);
  const launchTimerRef = useRef<number | undefined>(undefined);
  const settleTimerRef = useRef<number | undefined>(undefined);

  const updatePhase = useCallback((next: Phase) => {
    if (phaseRef.current !== next) {
      phaseRef.current = next;
      setPhaseState(next);
    }
  }, []);

  const resetComposerStyle = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const composer = composerRef.current;
    if (composer) {
      composer.style.setProperty('--pull', '0');
      composer.style.setProperty('--pull-y', '0px');
    }
    if (barRef.current) {
      barRef.current.style.width = '0%';
    }
  }, []);

  const schedulePullStyles = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      const dist = distanceRef.current;
      const progress = pullProgress(dist);
      const composer = composerRef.current;
      if (composer) {
        composer.style.setProperty('--pull', String(progress));
        composer.style.setProperty('--pull-y', `${dist}px`);
      }
      if (barRef.current) {
        barRef.current.style.width = `${progress * 100}%`;
      }
      rafRef.current = null;
    });
  }, []);

  const launchSequence = useCallback(async () => {
    if (busyRef.current) return;
    const body = draft.trim();
    if (!body) return;

    busyRef.current = true;
    setErrorMsg(null);
    updatePhase('launching');
    haptic('launch');

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (!reducedMotion) {
      await new Promise<void>((resolve) => {
        launchTimerRef.current = window.setTimeout(resolve, LAUNCH_DURATION_MS);
      });
    }

    updatePhase('sending');
    const key = draftKeyRef.current ?? generateIdempotencyKey();
    draftKeyRef.current = key;

    try {
      const note = await client.createNote({ body, source: 'pwa', send: true }, key);
      setDraft('');
      draftKeyRef.current = generateIdempotencyKey();
      await Promise.all([kvDel(DRAFT_BODY_KEY), kvDel(DRAFT_ID_KEY)]);
      onSent(note);

      if (settleTimerRef.current !== undefined) {
        window.clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = window.setTimeout(() => {
        // small grace period to allow the composer to settle visually
      }, SETTLE_DURATION_MS);

      resetComposerStyle();
      updatePhase('idle');
    } catch (err) {
      let message = "Nessuna rete: nota salvata, riprova";
      if (err instanceof ApiClientError) {
        message = err.title || message;
      }
      setErrorMsg(message);
      toast.push('error', message);
      resetComposerStyle();
      updatePhase('idle');
    } finally {
      busyRef.current = false;
      if (launchTimerRef.current !== undefined) {
        window.clearTimeout(launchTimerRef.current);
        launchTimerRef.current = undefined;
      }
    }
  }, [draft, client, onSent, toast, resetComposerStyle, updatePhase]);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    if (busyRef.current) return;
    e.preventDefault();
    startYRef.current = e.clientY;
    draggingRef.current = true;
    distanceRef.current = 0;
    didHapticTickRef.current = false;
    updatePhase('pulling');
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }, [updatePhase]);

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current || startYRef.current === null) return;
    e.preventDefault();
    const rawDistance = pullUpDistance(startYRef.current, e.clientY);
    const prevDistance = distanceRef.current;
    distanceRef.current = rawDistance;
    schedulePullStyles();

    const crossedUp = !shouldSend(prevDistance) && shouldSend(rawDistance);
    const crossedDown = shouldSend(prevDistance) && !shouldSend(rawDistance);

    if (crossedUp && !didHapticTickRef.current) {
      didHapticTickRef.current = true;
      haptic('tick');
    }

    if (crossedUp) {
      updatePhase('armed');
    } else if (crossedDown) {
      updatePhase('pulling');
    }
  }, [schedulePullStyles, updatePhase]);

  const handlePointerUp = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current || startYRef.current === null) return;
    draggingRef.current = false;

    const finalDistance = pullUpDistance(startYRef.current, e.clientY);
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    startYRef.current = null;

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (shouldSend(finalDistance)) {
      void launchSequence();
    } else {
      resetComposerStyle();
      updatePhase('idle');
    }
  }, [launchSequence, resetComposerStyle, updatePhase]);

  const handlePointerCancel = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    startYRef.current = null;
    resetComposerStyle();
    updatePhase('idle');
  }, [resetComposerStyle, updatePhase]);

  const handleTextChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    setErrorMsg(null);
    setDraft(e.target.value);
  }, []);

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
    const maxHeight = 280;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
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
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      if (debounceTimerRef.current !== undefined) {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (settleTimerRef.current !== undefined) {
        window.clearTimeout(settleTimerRef.current);
      }
      if (launchTimerRef.current !== undefined) {
        window.clearTimeout(launchTimerRef.current);
      }
    };
  }, []);

  const sendDisabled = !draft.trim() || phase === 'launching' || phase === 'sending';

  return (
    <div className="dock">
      <div
        ref={composerRef}
        className="composer"
        data-state={phase}
        aria-live="polite"
      >
        <button
          ref={handleRef}
          type="button"
          className="composer__handle"
          aria-label="Trascina in alto per inviare all'agente"
          disabled={phase === 'launching' || phase === 'sending'}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
        >
          <span className="composer__grip" />
          <span className="composer__chevrons" aria-hidden="true">
            <IconChevronUp size={20} />
            <IconChevronUp size={20} />
            <IconChevronUp size={20} />
          </span>
          <span className="composer__hint">
            {phase === 'armed'
              ? 'Rilascia per lanciare'
              : phase === 'launching'
                ? 'Inviata'
                : phase === 'sending'
                  ? 'Invio...'
                  : 'Trascina in alto per inviare'}
          </span>
        </button>

        <div className="composer__track">
          <div ref={barRef} className="composer__bar" />
        </div>

        <textarea
          ref={textareaRef}
          className="composer__field"
          value={draft}
          onChange={handleTextChange}
          placeholder="Scrivi una nota per l'agente…"
          aria-label="Testo della nota"
          maxLength={MAX_BODY_LENGTH}
          disabled={phase === 'launching' || phase === 'sending'}
        />

        <div className="composer__footer">
          <span className="composer__counter">
            {draft.length.toLocaleString('it-IT')} / {MAX_BODY_LENGTH.toLocaleString('it-IT')}
          </span>
          <button
            type="button"
            className="btn-primary"
            aria-label="Invia all'agente"
            disabled={sendDisabled}
            onClick={() => void launchSequence()}
          >
            <IconSend size={20} />
            <span>Invia</span>
          </button>
        </div>

        {errorMsg ? (
          <div className="composer-error" role="alert">
            {errorMsg}
          </div>
        ) : null}
      </div>
    </div>
  );
}
