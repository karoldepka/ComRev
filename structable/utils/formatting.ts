/** Swiss thousands grouping on display: 1'234'567.89, whatever separator the viewer's locale would use. */
export const GROUPING_SEPARATOR = "'";

/** An Intl formatter's output with its grouping separators shown the Swiss way (an apostrophe). */
export function withSwissGrouping(formatter: Intl.NumberFormat, value: number): string {
  return formatter.formatToParts(value).map((part) => (part.type === 'group' ? GROUPING_SEPARATOR : part.value)).join('');
}

export function formatNumberWithSpaces(value: number): string {
  if (!Number.isFinite(value)) return String(value);

  const sign = value < 0 ? '-' : '';
  const [integer, fraction] = Math.abs(value).toString().split('.');
  const groupedInteger = integer.replace(/\B(?=(\d{3})+(?!\d))/g, GROUPING_SEPARATOR);

  return fraction ? `${sign}${groupedInteger}.${fraction}` : `${sign}${groupedInteger}`;
}

export function formatNumericStringWithSpaces(value: string): string | null {
  const trimmed = value.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;

  const sign = /^[+-]/.test(trimmed) ? trimmed[0] : '';
  const unsigned = sign ? trimmed.slice(1) : trimmed;
  const [integer, fraction] = unsigned.split('.');
  const groupedInteger = integer.replace(/\B(?=(\d{3})+(?!\d))/g, GROUPING_SEPARATOR);

  return fraction === undefined ? `${sign}${groupedInteger}` : `${sign}${groupedInteger}.${fraction}`;
}

type FormatCellOptions = {
  formatNumericStrings?: boolean;
};

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

/** Date + time + the viewer's time zone, e.g. "25.10.2026, 16:18 CET". */
const timestampFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit',
  timeZoneName: 'short',
});

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A date (and time) typed into a timestamp cell, as an ISO timestamp: "now", "today", "2026-12-09",
 * "2026-12-09 14:03", "09.12.2026", "9.12.2026 14:03", or any ISO 8601 form. Times without a zone are local.
 * Blank → null; anything else → undefined (not a date).
 */
export function parseTimestampInput(text: string, now = new Date()): string | null | undefined {
  const typed = text.trim();
  if (typed === '') return null;
  const lower = typed.toLowerCase();
  if (lower === 'now') return now.toISOString();
  if (lower === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(typed);
  const isoLike = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(typed);
  const parts = dotted
    ? { y: dotted[3], m: dotted[2], d: dotted[1], h: dotted[4], min: dotted[5], s: dotted[6] }
    : isoLike
      ? { y: isoLike[1], m: isoLike[2], d: isoLike[3], h: isoLike[4], min: isoLike[5], s: isoLike[6] }
      : null;
  if (parts) {
    const date = new Date(Number(parts.y), Number(parts.m) - 1, Number(parts.d), Number(parts.h ?? 0), Number(parts.min ?? 0), Number(parts.s ?? 0));
    const valid = date.getFullYear() === Number(parts.y) && date.getMonth() === Number(parts.m) - 1 && date.getDate() === Number(parts.d);
    return valid ? date.toISOString() : undefined;
  }
  const parsed = ISO_TIMESTAMP.test(typed) ? new Date(typed) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : undefined;
}

/** "2026-12-09 14:03" in local time: how a timestamp is offered for editing. */
export function timestampEditText(value: unknown): string | undefined {
  if (typeof value !== 'string' || !ISO_TIMESTAMP.test(value)) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return undefined;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatTimestamp(value: string): string {
  const d = new Date(value);
  return isNaN(d.getTime()) ? value : timestampFormat.format(d);
}

export function formatCell(value: unknown, options: FormatCellOptions = {}): string {
  if (value === null || value === undefined) return '';
  if (ISO_TIMESTAMP.test(String(value))) return formatTimestamp(String(value));
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return formatNumberWithSpaces(value);
  if (options.formatNumericStrings && typeof value === 'string') {
    return formatNumericStringWithSpaces(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'number') return formatNumberWithSpaces(item);
        if (options.formatNumericStrings && typeof item === 'string') {
          return formatNumericStringWithSpaces(item) ?? item;
        }
        return item ?? '';
      })
      .join(', ');
  }
  return String(value);
}
