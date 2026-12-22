const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Older than this, the date says more than a number of hours. */
const HOURS_SHOWN = 48;

/** When something happened (ms), in words: "just now", "5 min ago", "3 h ago", then the date. */
export function timeAgo(when: number, now: number = Date.now()): string {
  if (!Number.isFinite(when)) return '';
  const elapsed = now - when;
  if (elapsed < MINUTE_MS) return 'just now';
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  if (elapsed < HOURS_SHOWN * HOUR_MS) return `${Math.floor(elapsed / HOUR_MS)} h ago`;
  return new Date(when).toLocaleDateString();
}
