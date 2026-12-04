import { describe, it, expect } from 'vitest';
import { pullUpDistance } from '../src/app/pull';
import { relativeTime, statusLabel, noteTitle } from '../src/app/ui/time';

describe('relativeTime', () => {
  const now = Date.parse('2024-12-04T12:00:00.000Z');

  it('adesso for under 10 seconds', () => {
    expect(relativeTime(new Date(now - 5_000).toISOString(), now)).toBe('adesso');
  });

  it('seconds', () => {
    expect(relativeTime(new Date(now - 45_000).toISOString(), now)).toBe('45 s fa');
  });

  it('minutes', () => {
    expect(relativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 min fa');
  });

  it('hours', () => {
    expect(relativeTime(new Date(now - 5 * 60 * 60_000).toISOString(), now)).toBe('5 h fa');
  });

  it('future', () => {
    expect(relativeTime(new Date(now + 60_000).toISOString(), now)).toBe('adesso');
  });

  it('invalid', () => {
    expect(relativeTime('not-a-date', now)).toBe('');
  });
});

describe('statusLabel', () => {
  it('maps all statuses', () => {
    expect(statusLabel('draft')).toBe('Bozza');
    expect(statusLabel('queued')).toBe('In coda');
    expect(statusLabel('processing')).toBe('In corso');
    expect(statusLabel('done')).toBe('Completata');
    expect(statusLabel('error')).toBe('Errore');
  });
});

describe('noteTitle', () => {
  it('uses provided title', () => {
    expect(noteTitle({ title: 'Ciao', body: 'Corpo' })).toBe('Ciao');
  });

  it('falls back to first 6 words', () => {
    expect(noteTitle({ body: 'uno due tre quattro cinque sei sette' })).toBe('uno due tre quattro cinque sei');
  });

  it('empty body returns default', () => {
    expect(noteTitle({ body: '' })).toBe('Senza titolo');
  });
});

describe('pullUpDistance', () => {
  it('zero when moving down', () => {
    expect(pullUpDistance(100, 120)).toBe(0);
  });

  it('raw up to threshold', () => {
    expect(pullUpDistance(100, 80)).toBe(20);
    expect(pullUpDistance(100, 20)).toBe(80);
  });

  it('applies resistance above threshold', () => {
    expect(pullUpDistance(100, 0)).toBe(80 + 20 * 0.5);
    expect(pullUpDistance(100, -20)).toBe(80 + 40 * 0.5);
  });
});
