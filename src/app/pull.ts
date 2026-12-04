export const PULL_THRESHOLD = 80;

export function pullDistance(startY: number, currentY: number): number {
  const raw = Math.max(0, currentY - startY);
  if (raw <= PULL_THRESHOLD) return raw;
  return PULL_THRESHOLD + (raw - PULL_THRESHOLD) * 0.5;
}

export function pullProgress(distance: number): number {
  return Math.min(1, Math.max(0, distance / PULL_THRESHOLD));
}

export function shouldSend(distance: number): boolean {
  return distance >= PULL_THRESHOLD;
}

export function pullUpDistance(startY: number, currentY: number): number {
  const raw = Math.max(0, startY - currentY);
  if (raw <= PULL_THRESHOLD) return raw;
  return PULL_THRESHOLD + (raw - PULL_THRESHOLD) * 0.5;
}
