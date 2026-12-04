import type { ApiClient, StreamEvent } from './api';

/**
 * Apre un flusso SSE verso `/stream`.
 *
 * Non usa `EventSource` perché serve l'header `Authorization`.
 * Riconnette con backoff e, dopo 3 tentativi falliti, commuta
 * a polling ogni 3 secondi sintetizzando eventi `note.updated`.
 * La funzione restituita arresta completamente il flusso.
 */
export function openStream(
  client: ApiClient,
  onEvent: (event: StreamEvent) => void,
  onState: (state: 'live' | 'polling' | 'offline') => void
): () => void {
  const backoff = [1000, 2000, 5000, 15000];
  let lastEventId: string | undefined;
  let connectFailures = 0;
  let mode: 'live' | 'polling' | 'offline' = 'offline';
  let streamAbortController: AbortController | null = null;
  let pollTimer: number | undefined;
  let reconnectTimer: number | undefined;
  let paused = false;
  let destroyed = false;

  const setMode = (next: 'live' | 'polling' | 'offline') => {
    if (mode !== next) {
      mode = next;
      onState(next);
    }
  };

  const abortStream = () => {
    if (streamAbortController) {
      streamAbortController.abort();
      streamAbortController = null;
    }
  };

  const stopPolling = () => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  const clearReconnect = () => {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const processRawEvent = (raw: string) => {
    let id: string | undefined;
    let eventType: string | undefined;
    const dataLines: string[] = [];

    for (const line of raw.split('\n')) {
      if (line.startsWith('id:')) {
        id = line.slice(3).trim();
      } else if (line.startsWith('event:')) {
        eventType = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const data = line.slice(5);
        dataLines.push(data.startsWith(' ') ? data.slice(1) : data);
      }
    }

    if (dataLines.length === 0) return;
    if (id) lastEventId = id;
    if (eventType === 'heartbeat') return; // liveness only

    let payload: StreamEvent;
    try {
      payload = JSON.parse(dataLines.join('\n')) as StreamEvent;
    } catch {
      return;
    }

    if (!payload.type && eventType) {
      payload.type = eventType as StreamEvent['type'];
    }
    onEvent(payload);
  };

  const extractEvents = (buffer: string): { events: string[]; remainder: string } => {
    const chunks = buffer.split('\n\n');
    if (chunks.length === 1) {
      return { events: [], remainder: buffer };
    }
    return {
      events: chunks.slice(0, -1),
      remainder: chunks[chunks.length - 1]
    };
  };

  async function startLiveStream(): Promise<void> {
    if (paused || destroyed) return;

    clearReconnect();
    abortStream();

    const controller = new AbortController();
    streamAbortController = controller;

    try {
      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
        Authorization: `Bearer ${client.token}`
      };
      if (lastEventId) headers['Last-Event-ID'] = lastEventId;

      const res = await fetch(`${client.baseUrl}/stream`, {
        headers,
        signal: controller.signal
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.body) {
        throw new Error('No stream body');
      }

      connectFailures = 0;
      setMode('live');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = extractEvents(buffer);
        buffer = parsed.remainder;
        for (const raw of parsed.events) {
          processRawEvent(raw);
        }

        if (paused || destroyed || controller.signal.aborted) break;
      }

      // Stream ended normally: reconnect
      throw new Error('Stream ended');
    } catch (err) {
      if (controller.signal.aborted || paused || destroyed) return;
      streamAbortController = null;
      connectFailures++;
      setMode('offline');

      const delay = backoff[Math.min(connectFailures - 1, backoff.length - 1)];
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = undefined;
        start();
      }, delay);
    }
  }

  function startPolling(): void {
    if (paused || destroyed) return;

    clearReconnect();
    abortStream();
    stopPolling();
    setMode('polling');

    const tick = async () => {
      if (paused || destroyed) return;
      try {
        const result = await client.listNotes({ since: lastEventId });
        for (const note of result.data) {
          const evt: StreamEvent = {
            type: 'note.updated',
            note_id: note.id,
            note,
            at: note.updated_at
          };
          onEvent(evt);
        }
      } catch {
        // ignore polling errors, keep trying
      }
    };

    tick();
    pollTimer = window.setInterval(tick, 3000);
  }

  function start(): void {
    if (paused || destroyed) return;
    if (connectFailures >= 3) {
      startPolling();
    } else {
      void startLiveStream();
    }
  }

  function handleVisibilityChange(): void {
    if (document.visibilityState === 'hidden') {
      paused = true;
      abortStream();
      stopPolling();
      clearReconnect();
      setMode('offline');
    } else {
      paused = false;
      if (!destroyed) start();
    }
  }

  document.addEventListener('visibilitychange', handleVisibilityChange);
  start();

  return () => {
    destroyed = true;
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    abortStream();
    stopPolling();
    clearReconnect();
    setMode('offline');
  };
}
