/**
 * Today's date / the time into cells, as in Google Sheets: Ctrl+; the date, Ctrl+Shift+; the time,
 * Ctrl+Alt+Shift+; both. In the editor at the caret; otherwise into every selected cell.
 */
export type NowKind = 'date' | 'time' | 'dateTime';

export const NOW_LABELS: Record<NowKind, string> = { date: 'today’s date', time: 'the time', dateTime: 'the date and time' };

type KeyLike = { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; code: string };

/** Which of the three a key press asks for (`code` is the physical ; key, whatever the layout types there). */
export function nowShortcut(e: KeyLike): NowKind | null {
  if (!(e.ctrlKey || e.metaKey) || e.code !== 'Semicolon') return null;
  if (e.altKey) return e.shiftKey ? 'dateTime' : null;
  return e.shiftKey ? 'time' : 'date';
}

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * As text: "2026-12-13", "14:05", "2026-12-13 14:05" (this device's clock). A date column gets the words its
 * editor understands ("today" / "now"), so it stores a real timestamp.
 */
export function nowText(kind: NowKind, forTimestampColumn = false, now = new Date()): string {
  if (forTimestampColumn) return kind === 'date' ? 'today' : 'now';
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return kind === 'date' ? date : kind === 'time' ? time : `${date} ${time}`;
}
