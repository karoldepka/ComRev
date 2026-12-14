/**
 * The basic Google Sheets functions for formulas, with Sheets' names and argument order (e.g. `IF(_.done, "✓", "")`,
 * `ROUND(_.price * 1.23, 2)`, `LEFT(_.code, 3)`). A formula works on one row, so a "range" is the values given.
 * Blank counts as 0 in arithmetic and as "" in text, as in Sheets. A value that is not what a function needs
 * (e.g. text where a number goes) is an error: the cell shows it instead of a quietly wrong result.
 */

type SheetFunction = (...args: never[]) => unknown;

const isBlank = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
/** A value as text: blank as "", a list as its items joined. */
export const asText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(asText).join(', ');
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
};

/** A value as a number: blank as 0, TRUE/FALSE as 1/0; anything else not numeric is an error. */
function asNumber(value: unknown): number {
  if (isBlank(value)) return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const number = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(number)) throw new Error(`"${asText(value)}" is not a number`);
  return number;
}

/** The numbers among the values (lists flattened); text and blanks are skipped, as Sheets does in a range. */
const numbersIn = (values: unknown[]): number[] =>
  values.flat(Infinity).flatMap((value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? [value] : [];
    if (typeof value !== 'string' || value.trim() === '') return [];
    const number = Number(value);
    return Number.isFinite(number) ? [number] : [];
  });

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A value as a date; "2026-03-01" is that day here (not midnight UTC). */
function asDate(value: unknown): Date {
  const match = typeof value === 'string' ? DATE_ONLY.exec(value.trim()) : null;
  const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : value instanceof Date ? value
    : new Date(typeof value === 'number' ? value : asText(value));
  if (Number.isNaN(date.getTime())) throw new Error(`"${asText(value)}" is not a date`);
  return date;
}

const pad = (number: number) => String(number).padStart(2, '0');
/** A day as "YYYY-MM-DD" (how date cells store it). */
const dayText = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const MS_PER_DAY = 86_400_000;
const dayNumber = (date: Date) => Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY);

/**
 * Rounds `value` to `places` decimals, `round` (Math.round / ceil / floor) applied to its size (so ROUNDUP goes away
 * from 0 and ROUNDDOWN towards it), at 15 significant digits as Sheets computes (1.005 is 1.005, not 1.00499…).
 */
function roundBy(round: (value: number) => number, value: unknown, places: unknown = 0): number {
  const factor = 10 ** asNumber(places);
  const number = asNumber(value);
  return (Math.sign(number) * round(Number((Math.abs(number) * factor).toPrecision(15)))) / factor;
}

/** Equality as Sheets compares: text without regard to case, a blank equal to "" and to 0. */
export function sheetsEqual(left: unknown, right: unknown): boolean {
  if (isBlank(left) || isBlank(right)) return (isBlank(left) || left === 0) && (isBlank(right) || right === 0);
  if (typeof left === 'string' && typeof right === 'string') return left.toLowerCase() === right.toLowerCase();
  return left == right; // eslint-disable-line eqeqeq -- "3" equals 3, as in Sheets
}

const average = (...values: unknown[]) => {
  const list = numbersIn(values);
  if (list.length === 0) throw new Error('AVERAGE of no numbers');
  return list.reduce((total, value) => total + value, 0) / list.length;
};

const MATH: Record<string, SheetFunction> = {
  SUM: (...values: unknown[]) => numbersIn(values).reduce((total, value) => total + value, 0),
  AVERAGE: average,
  MIN: (...values: unknown[]) => { const list = numbersIn(values); return list.length ? Math.min(...list) : 0; },
  MAX: (...values: unknown[]) => { const list = numbersIn(values); return list.length ? Math.max(...list) : 0; },
  COUNT: (...values: unknown[]) => numbersIn(values).length,
  COUNTA: (...values: unknown[]) => values.flat(Infinity).filter((value) => !isBlank(value)).length,
  PRODUCT: (...values: unknown[]) => numbersIn(values).reduce((total, value) => total * value, 1),
  MEDIAN: (...values: unknown[]) => {
    const list = numbersIn(values).sort((a, b) => a - b);
    if (list.length === 0) throw new Error('MEDIAN of no numbers');
    const middle = Math.floor(list.length / 2);
    return list.length % 2 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
  },
  ROUND: (value: unknown, places?: unknown) => roundBy(Math.round, value, places),
  ROUNDUP: (value: unknown, places?: unknown) => roundBy(Math.ceil, value, places),
  ROUNDDOWN: (value: unknown, places?: unknown) => roundBy(Math.floor, value, places),
  INT: (value: unknown) => Math.floor(asNumber(value)),
  MOD: (dividend: unknown, divisor: unknown) => {
    const by = asNumber(divisor);
    if (by === 0) throw new Error('MOD by 0');
    const number = asNumber(dividend);
    return number - by * Math.floor(number / by);
  },
  POWER: (base: unknown, exponent: unknown) => asNumber(base) ** asNumber(exponent),
  SQRT: (value: unknown) => {
    const number = asNumber(value);
    if (number < 0) throw new Error('SQRT of a negative number');
    return Math.sqrt(number);
  },
  ABS: (value: unknown) => Math.abs(asNumber(value)),
  CEILING: (value: unknown, factor: unknown = 1) => { const by = asNumber(factor) || 1; return Math.ceil(asNumber(value) / by) * by; },
  FLOOR: (value: unknown, factor: unknown = 1) => { const by = asNumber(factor) || 1; return Math.floor(asNumber(value) / by) * by; },
};

const LOGIC: Record<string, SheetFunction> = {
  IF: (condition: unknown, then: unknown = true, otherwise: unknown = false) => (condition ? then : otherwise),
  AND: (...values: unknown[]) => values.flat(Infinity).every(Boolean),
  OR: (...values: unknown[]) => values.flat(Infinity).some(Boolean),
  NOT: (value: unknown) => !value,
  /** The value, or `fallback` when it is blank or not a number (its arguments are computed first, so it cannot catch). */
  IFERROR: (value: unknown, fallback: unknown = '') => (isBlank(value) || (typeof value === 'number' && !Number.isFinite(value)) ? fallback : value),
  ISBLANK: (value: unknown) => isBlank(value),
  ISNUMBER: (value: unknown) => typeof value === 'number' && Number.isFinite(value),
  ISTEXT: (value: unknown) => typeof value === 'string' && value !== '',
};

const TEXT: Record<string, SheetFunction> = {
  CONCATENATE: (...values: unknown[]) => values.flat(Infinity).map(asText).join(''),
  CONCAT: (left: unknown, right: unknown) => asText(left) + asText(right),
  TEXTJOIN: (delimiter: unknown, ignoreEmpty: unknown, ...values: unknown[]) =>
    values.flat(Infinity).filter((value) => !ignoreEmpty || !isBlank(value)).map(asText).join(asText(delimiter)),
  LEFT: (text: unknown, count: unknown = 1) => asText(text).slice(0, asNumber(count)),
  RIGHT: (text: unknown, count: unknown = 1) => { const value = asText(text); const n = asNumber(count); return n > 0 ? value.slice(-n) : ''; },
  MID: (text: unknown, start: unknown, count: unknown) => {
    const from = asNumber(start) - 1;
    if (from < 0) throw new Error('MID starts at 1');
    return asText(text).slice(from, from + asNumber(count));
  },
  LEN: (value: unknown) => (Array.isArray(value) ? value.length : asText(value).length),
  UPPER: (text: unknown) => asText(text).toUpperCase(),
  LOWER: (text: unknown) => asText(text).toLowerCase(),
  PROPER: (text: unknown) => asText(text).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_all, before: string, letter: string) => before + letter.toUpperCase()),
  TRIM: (text: unknown) => asText(text).trim().replace(/ {2,}/g, ' '),
  SUBSTITUTE: (text: unknown, search: unknown, replacement: unknown, occurrence?: unknown) => {
    const value = asText(text);
    const needle = asText(search);
    if (!needle) return value;
    if (occurrence === undefined) return value.split(needle).join(asText(replacement));
    let seen = 0;
    return value.replace(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), (match) => (++seen === asNumber(occurrence) ? asText(replacement) : match));
  },
  FIND: (search: unknown, text: unknown, start: unknown = 1) => {
    const at = asText(text).indexOf(asText(search), asNumber(start) - 1);
    if (at < 0) throw new Error(`FIND: "${asText(search)}" not found`);
    return at + 1;
  },
  SEARCH: (search: unknown, text: unknown, start: unknown = 1) => {
    const at = asText(text).toLowerCase().indexOf(asText(search).toLowerCase(), asNumber(start) - 1);
    if (at < 0) throw new Error(`SEARCH: "${asText(search)}" not found`);
    return at + 1;
  },
  REPT: (text: unknown, times: unknown) => asText(text).repeat(Math.max(0, asNumber(times))),
  EXACT: (left: unknown, right: unknown) => asText(left) === asText(right),
  VALUE: (text: unknown) => asNumber(text),
  TEXT: (value: unknown) => asText(value),
};

const DATES: Record<string, SheetFunction> = {
  TODAY: () => dayText(new Date()),
  NOW: () => new Date().toISOString(),
  DATE: (year: unknown, month: unknown, day: unknown) => dayText(new Date(asNumber(year), asNumber(month) - 1, asNumber(day))),
  YEAR: (date: unknown) => asDate(date).getFullYear(),
  MONTH: (date: unknown) => asDate(date).getMonth() + 1,
  DAY: (date: unknown) => asDate(date).getDate(),
  /** Day of the week, Sunday = 1 (type 1, Sheets' default) or Monday = 1 (type 2). */
  WEEKDAY: (date: unknown, type: unknown = 1) => {
    const sundayFirst = asDate(date).getDay();
    return asNumber(type) === 2 ? ((sundayFirst + 6) % 7) + 1 : sundayFirst + 1;
  },
  DAYS: (end: unknown, start: unknown) => dayNumber(asDate(end)) - dayNumber(asDate(start)),
};

/** The Sheets functions by name (upper case, as Sheets writes them). */
export const SHEET_FUNCTIONS: Record<string, SheetFunction> = { ...MATH, ...LOGIC, ...TEXT, ...DATES };

/** Earlier names of this app's formulas, still understood. */
export const SHEET_FUNCTION_ALIASES: Record<string, string> = { avg: 'AVERAGE', ceil: 'CEILING', number: 'VALUE' };
