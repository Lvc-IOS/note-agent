import { useCallback, useEffect, useState } from 'react';

export type Theme = 'system' | 'dark' | 'light';

const STORAGE_KEY = 'note-agent:theme';

export function getStoredTheme(): Theme {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'system';
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'dark' || stored === 'light' || stored === 'system') return stored;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', theme);
  }

  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;

  if (theme === 'dark') {
    meta.setAttribute('content', '#0b0b0f');
  } else if (theme === 'light') {
    meta.setAttribute('content', '#f4f4f7');
  } else {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    meta.setAttribute('content', mq?.matches ? '#0b0b0f' : '#f4f4f7');
  }
}

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => getStoredTheme());

  useEffect(() => {
    applyTheme(theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const cycleTheme = useCallback(() => {
    setTheme((prev) => {
      if (prev === 'dark') return 'light';
      if (prev === 'light') return 'system';
      return 'dark';
    });
  }, []);

  return [theme, cycleTheme];
}
