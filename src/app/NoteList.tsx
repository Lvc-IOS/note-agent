import type { Note } from './api';

const STATUS_LABELS: Record<Note['status'], string> = {
  draft: 'Bozza',
  queued: 'In coda',
  processing: 'In elaborazione',
  done: 'Completata',
  error: 'Errore'
};

function extractFirstWords(body: string): string {
  const words = body.trim().split(/\s+/);
  const slice = words.slice(0, 6).join(' ');
  return slice.length > 0 ? slice : 'Nuova nota';
}

function formatRelativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  const now = Date.now();
  const diffSec = Math.round((now - then) / 1000);
  const absSec = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat('it', { numeric: 'auto' });

  if (absSec < 60) return 'adesso';

  const minutes = Math.round(absSec / 60);
  if (minutes < 60) return rtf.format(-minutes, 'minute');

  const hours = Math.round(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');

  const days = Math.round(hours / 24);
  if (days < 30) return rtf.format(-days, 'day');

  const months = Math.round(days / 30);
  if (months < 12) return rtf.format(-months, 'month');

  const years = Math.round(days / 365);
  return rtf.format(-years, 'year');
}

interface NoteListProps {
  notes: Note[];
  onSelect: (id: string) => void;
}

export default function NoteList({ notes, onSelect }: NoteListProps) {
  if (notes.length === 0) {
    return <div className="notes-empty">Nessuna nota</div>;
  }

  return (
    <ul className="note-list">
      {notes.map((note) => {
        const title = note.title?.trim() || extractFirstWords(note.body);
        const preview = note.body.slice(0, 120);

        return (
          <li key={note.id}>
            <button type="button" className="note-card" onClick={() => onSelect(note.id)}>
              <div className="note-card-head">
                <span className="note-title">{title}</span>
                <span className={`status-chip status-${note.status}`}>
                  {STATUS_LABELS[note.status]}
                </span>
              </div>
              <p className="note-preview">{preview}</p>
              <time className="note-time">{formatRelativeTime(note.updated_at)}</time>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
