import { dividedBy, sum, times } from './decimal';

/**
 * Numbers typed with a unit, so they can be added up: durations ("1h", "30m", "1h 30m", "1.5 hours") add up across
 * units (1h + 30m = 90m); any other unit only with the same unit ("3 kg" + "5 kg" = "8 kg", "$5" + "$7" = "$12").
 */
import { withSwissGrouping } from './formatting';

export type Quantity =
  | { kind: 'number'; value: number }
  /** `seconds`; `unitSeconds`: the smallest unit it was typed in (shown in that unit). */
  | { kind: 'time'; seconds: number; unitSeconds: number }
  /** `prefix`: the unit goes before the number ("$5"). */
  | { kind: 'unit'; value: number; unit: string; prefix: boolean };

const SECOND = 1;
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;
const WEEK = 604_800;

/** Time units as typed (lowercase), in seconds. "m" is minutes, as in time tracking. */
const TIME_UNITS: Record<string, number> = {
  s: SECOND, sec: SECOND, secs: SECOND, second: SECOND, seconds: SECOND,
  m: MINUTE, min: MINUTE, mins: MINUTE, minute: MINUTE, minutes: MINUTE,
  h: HOUR, hr: HOUR, hrs: HOUR, hour: HOUR, hours: HOUR,
  d: DAY, day: DAY, days: DAY,
  w: WEEK, wk: WEEK, week: WEEK, weeks: WEEK,
};

/** Shortest names, largest first (for showing a duration). */
const TIME_NAMES: [number, string][] = [[WEEK, 'w'], [DAY, 'd'], [HOUR, 'h'], [MINUTE, 'm'], [SECOND, 's']];

const NUMBER = String.raw`[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d+)?`;

/** Whether this device writes 1.5 as "1,5" (then a comma is the decimal mark, never a thousands separator). */
const DECIMAL_COMMA = new Intl.NumberFormat().formatToParts(1.5).some((part) => part.type === 'decimal' && part.value === ',');

/**
 * "1,234.5" → 1234.5 and "1,5" → 1.5 everywhere; "1,234" → 1234, or 1.234 where a comma is the decimal mark;
 * "12" → 12.
 */
function numberOf(text: string, decimalComma = DECIMAL_COMMA): number {
  const thousands = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) && (!decimalComma || text.includes('.') || text.split(',').length > 2);
  return Number(thousands ? text.replace(/,/g, '') : text.replace(',', '.'));
}

const WHOLE_NUMBER = new RegExp(`^${NUMBER}$`);
const TIME_PART = new RegExp(`(${NUMBER})\\s*([a-zA-Z]+)`, 'g');
/** A unit after the number: a word, "%", "°C", "m²", "km/h", a currency symbol. */
const UNIT_AFTER = new RegExp(`^(${NUMBER})\\s*([\\p{L}\\p{Sc}%°][\\p{L}\\p{Sc}%°/²³]*)$`, 'u');
/** Only a currency symbol goes before the number ("$5", "€ 12"; not "v2"). */
const UNIT_BEFORE = new RegExp(`^(\\p{Sc})\\s*(${NUMBER})$`, 'u');

/** A cell's text as a quantity, or null when it is not one (plain text, several numbers, …). */
export function parseQuantity(text: string): Quantity | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (WHOLE_NUMBER.test(trimmed)) return { kind: 'number', value: numberOf(trimmed) };
  const parts = [...trimmed.matchAll(TIME_PART)];
  if (parts.length > 0 && trimmed.replace(TIME_PART, '').trim() === '' && parts.every((part) => TIME_UNITS[part[2].toLowerCase()])) {
    const units = parts.map((part) => TIME_UNITS[part[2].toLowerCase()]);
    const seconds = sum(parts.map((part, index) => times(numberOf(part[1]), units[index])));
    return { kind: 'time', seconds, unitSeconds: Math.min(...units) };
  }
  const after = UNIT_AFTER.exec(trimmed);
  if (after) return { kind: 'unit', value: numberOf(after[1]), unit: after[2], prefix: false };
  const before = UNIT_BEFORE.exec(trimmed);
  if (before) return { kind: 'unit', value: numberOf(before[2]), unit: before[1], prefix: true };
  return null;
}

/** A cell value as a quantity: numbers as they are, text when it reads as one. */
export function quantityOf(value: unknown): Quantity | null {
  if (typeof value === 'number') return Number.isFinite(value) ? { kind: 'number', value } : null;
  return typeof value === 'string' ? parseQuantity(value) : null;
}

const FORMAT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export const formatNumber = (value: number): string => withSwissGrouping(FORMAT, value);

/** "1h 30m" (whole units, largest first; the seconds part rounded). */
function compoundDuration(seconds: number): string {
  let rest = Math.round(Math.abs(seconds));
  const parts: string[] = [];
  for (const [size, name] of TIME_NAMES.slice(1)) {
    const count = Math.floor(rest / size);
    if (count > 0) parts.push(`${count}${name}`);
    rest -= count * size;
  }
  return `${seconds < 0 ? '-' : ''}${parts.join(' ') || '0s'}`;
}

/** In the smallest unit typed ("90m"), and as "1h 30m" too when that says it differently. */
export function formatDuration(seconds: number, unitSeconds: number): string {
  const name = TIME_NAMES.find(([size]) => size === unitSeconds)?.[1] ?? 's';
  const simple = `${formatNumber(dividedBy(seconds, unitSeconds))}${name}`;
  const compound = compoundDuration(seconds);
  return compound === simple ? simple : `${simple} (${compound})`;
}

export function formatUnit(value: number, unit: string, prefix: boolean): string {
  return prefix ? `${unit}${formatNumber(value)}` : `${formatNumber(value)} ${unit}`;
}
