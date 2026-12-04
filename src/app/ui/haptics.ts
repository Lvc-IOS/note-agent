export function haptic(kind: 'tick' | 'launch' | 'error'): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;

  try {
    if (kind === 'tick') {
      navigator.vibrate(10);
    } else if (kind === 'launch') {
      navigator.vibrate([12, 40, 24]);
    } else {
      navigator.vibrate([30, 40, 30]);
    }
  } catch {
    // ignore vibration errors
  }
}
