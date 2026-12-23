import type { SentChange } from './syncClient';

/** How long sent changes are remembered for laying over older copies. */
export const SENT_MEMORY_MS = 30 * 60_000;

/** Sent changes (in the order they were sent) still worth knowing at `now`: of each cell the last edit, newest `limit`. */
export function recentSent(entries: SentChange[], now: number, limit: number): SentChange[] {
  const recent = entries.filter((entry) => now - entry.sentAt < SENT_MEMORY_MS);
  const lastOfEach = new Map(recent.map((entry) => [entry.change.target, entry]));
  return [...lastOfEach.values()].sort((a, b) => a.sentAt - b.sentAt).slice(-limit);
}
