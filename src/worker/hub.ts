import { ulid } from './ulid';
import type { Env } from './types';
import type { StreamEvent } from './events';

const encoder = new TextEncoder();

interface Subscriber {
  id: number;
  controller: ReadableStreamDefaultController<Uint8Array>;
}

const MAX_BUFFERED_EVENTS = 100;
const HEARTBEAT_INTERVAL_MS = 25_000;

export class NoteHub {
  private subscribers = new Map<number, Subscriber>();
  private nextSubscriberId = 1;
  private buffer: StreamEvent[] = [];
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/subscribe') {
      return this.subscribe(request);
    }

    if (url.pathname === '/publish') {
      return this.publish(request);
    }

    return new Response('not found', { status: 404 });
  }

  private subscribe(request: Request): Response {
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor') ?? request.headers.get('Last-Event-ID') ?? '';
    const self = this;
    let sub: Subscriber | undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const subscriber: Subscriber = {
          id: self.nextSubscriberId++,
          controller,
        };

        self.subscribers.set(subscriber.id, subscriber);
        sub = subscriber;

        for (const event of self.buffer) {
          if (!cursor || event.id > cursor) {
            subscriber.controller.enqueue(encoder.encode(self.formatSse(event)));
          }
        }

        self.startHeartbeat();
      },
      cancel() {
        if (sub) {
          self.removeSubscriber(sub.id);
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  }

  private async publish(request: Request): Promise<Response> {
    let event: StreamEvent;
    try {
      event = await request.json() as StreamEvent;
    } catch {
      return new Response('invalid json', { status: 400 });
    }

    if (!event.id) {
      event.id = ulid();
    }
    if (!event.at) {
      event.at = new Date().toISOString();
    }

    const sse = this.formatSse(event);

    if (event.type !== 'heartbeat') {
      this.buffer.push(event);
      if (this.buffer.length > MAX_BUFFERED_EVENTS) {
        this.buffer.shift();
      }
    }

    this.broadcast(sse);
    return new Response(null, { status: 204 });
  }

  private formatSse(event: StreamEvent): string {
    let result = '';
    if (event.id) {
      result += `id: ${event.id}\n`;
    }
    result += `event: ${event.type}\n`;
    result += `data: ${JSON.stringify(event)}\n\n`;
    return result;
  }

  private broadcast(sse: string): void {
    const bytes = encoder.encode(sse);
    for (const subscriber of this.subscribers.values()) {
      try {
        subscriber.controller.enqueue(bytes);
      } catch {
        this.subscribers.delete(subscriber.id);
      }
    }

    if (this.subscribers.size === 0) {
      this.stopHeartbeat();
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null || this.subscribers.size === 0) {
      return;
    }

    this.heartbeatTimer = setInterval(() => {
      const event: StreamEvent = {
        id: ulid(),
        type: 'heartbeat',
        at: new Date().toISOString(),
      };
      this.broadcast(this.formatSse(event));
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null && this.subscribers.size === 0) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private removeSubscriber(id: number): void {
    this.subscribers.delete(id);
    this.stopHeartbeat();
  }
}
