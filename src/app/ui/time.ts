import type { NoteStatus } from '../api';

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

function truncate(value: string, max = 48): string {
  return value.length > max ? value.slice(0, max) : value;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const diff = now - date.getTime();
  if (diff < 0) return 'adesso';

  const sec = Math.floor(diff / 1000);
  if (sec < 10) return 'adesso';
  if (sec < 60) return `${sec} s fa`;

  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min fa`;

  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} h fa`;

  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const startNow = startOfDay(new Date(now));
  const startDate = startOfDay(date);
  const dayDiff = Math.round((startNow - startDate) / 86_400_000);

  if (dayDiff === 1) return 'ieri';
  if (dayDiff > 1 && dayDiff < 7) return `${dayDiff} g fa`;

  const day = date.getDate();
  const month = MONTHS[date.getMonth()] ?? '';
  return `${day} ${month}`;
}

const STATUS_LABELS: Record<NoteStatus, string> = {
  draft: 'Bozza',
  queued: 'In coda',
  processing: 'In corso',
  done: 'Completata',
  error: 'Errore',
};

export function statusLabel(status: NoteStatus): string {
  return STATUS_LABELS[status];
}

export function noteTitle(note: { title?: string | null; body: string }): string {
  const title = note.title?.trim();
  if (title) return truncate(title);

  const body = note.body.trim();
  if (!body) return 'Senza titolo';

  const words = body.split(/\s+/).slice(0, 6).join(' ');
  return truncate(words) || 'Senza titolo';
}
