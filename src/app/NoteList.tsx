import { useEffect, useMemo, useState } from 'react';
import type { Note } from './api';
import { StatusChip } from './ui/StatusChip';
import { NoteListSkeleton } from './ui/Skeleton';
import { EmptyState } from './ui/EmptyState';
import { noteTitle, relativeTime } from './ui/time';

type Filter = 'all' | 'active' | 'done' | 'error';

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'Tutte' },
  { value: 'active', label: 'In corso' },
  { value: 'done', label: 'Completate' },
  { value: 'error', label: 'Errori' },
];

interface NoteListProps {
  notes: Note[];
  loading: boolean;
  newIds: Set<string>;
  onSelect: (id: string) => void;
}

export default function NoteList({ notes, loading, newIds, onSelect }: NoteListProps) {
  const [activeFilter, setActiveFilter] = useState<Filter>('all');
  const [, setNow] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setNow((x) => x + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const counts = useMemo<Record<Filter, number>>(() => {
    const result: Record<Filter, number> = {
      all: notes.length,
      active: 0,
      done: 0,
      error: 0,
    };
    for (const note of notes) {
      if (note.status === 'queued' || note.status === 'processing') {
        result.active += 1;
      } else if (note.status === 'done') {
        result.done += 1;
      } else if (note.status === 'error') {
        result.error += 1;
      }
    }
    return result;
  }, [notes]);

  const filteredNotes = useMemo(() => {
    if (activeFilter === 'all') return notes;
    if (activeFilter === 'active') {
      return notes.filter((note) => note.status === 'queued' || note.status === 'processing');
    }
    if (activeFilter === 'done') {
      return notes.filter((note) => note.status === 'done');
    }
    return notes.filter((note) => note.status === 'error');
  }, [notes, activeFilter]);

  return (
    <div className="note-list-section">
      <div className="seg" role="tablist" aria-label="Filtra note">
        {FILTERS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            className="seg__item"
            role="tab"
            aria-selected={activeFilter === value}
            onClick={() => setActiveFilter(value)}
          >
            <span>{label}</span>
            <span className="seg__count">{counts[value]}</span>
          </button>
        ))}
      </div>

      {loading && notes.length === 0 ? (
        <NoteListSkeleton />
      ) : filteredNotes.length === 0 ? (
        <EmptyState
          title={activeFilter !== 'all' ? 'Nessuna nota qui' : 'Nessuna nota'}
          text={
            activeFilter !== 'all'
              ? 'Prova a cambiare filtro.'
              : "Crea la tua prima nota dall'agente."
          }
        />
      ) : (
        <ul className="note-list">
          {filteredNotes.map((note) => {
            const title = noteTitle(note);
            return (
              <li key={note.id}>
                <button
                  type="button"
                  className="note-card"
                  data-status={note.status}
                  data-new={newIds.has(note.id) ? 'true' : undefined}
                  onClick={() => onSelect(note.id)}
                  aria-label={title}
                >
                  <div className="note-card__top">
                    <StatusChip status={note.status} />
                    <time className="time">{relativeTime(note.updated_at)}</time>
                  </div>
                  <div className="note-card__title">{title}</div>
                  <p className="note-card__preview">{note.body}</p>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
