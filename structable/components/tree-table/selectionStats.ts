import { dividedBy, sum } from '../../utils/decimal';
import { formatDuration, formatNumber, formatUnit, quantityOf } from '../../utils/quantity';
import { asTriangular, meanOf, modeOf } from './triangular';

/**
 * What the bottom bar says about the selected cells, as in Google Sheets: how many hold something, and for the
 * numbers among them their sum, average, minimum and maximum. Numbers with units add up too (1h + 30m = 90m;
 * "3 kg" + "5 kg"), as do three-point estimates (min – most likely – max, added part by part). Which of these
 * show is a setting. Added up as the decimals written (0.1 + 0.2 is 0.3).
 */
export const STAT_KINDS = ['sum', 'average', 'min', 'max', 'count', 'words', 'characters'] as const;
export type StatKind = (typeof STAT_KINDS)[number];

export const STAT_LABELS: Record<StatKind, string> = {
  sum: 'Sum',
  average: 'Average',
  min: 'Min',
  max: 'Max',
  count: 'Count',
  words: 'Words',
  characters: 'Characters',
};

/** Totals of one kind of number (plain, durations, or one unit), shown with `format`. */
type Totals = { count: number; sum: number; min: number; max: number; format: (value: number) => string };

/** Three-point estimates added up part by part; `mean` = the sum of their means. */
type TriangularTotals = { count: number; min: number; mode: number; max: number; mean: number };

export type SelectionStats = {
  /** Cells holding a value (empty ones are not counted). */
  count: number;
  /** One per kind of number, plain numbers first. */
  totals: Totals[];
  triangular: TriangularTotals | null;
  /** Words and characters in the text that is not a number (as Google Docs' word count). */
  words: number;
  characters: number;
};

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;

type Group = { values: number[]; format: (value: number) => string };

/**
 * The values grouped by kind of number (plain, durations in seconds, each other unit), plain numbers first; plain
 * numbers shown with `plainFormat` (the column's number format, when the cells share one).
 */
function numberGroups(values: readonly unknown[], plainFormat: (value: number) => string): Group[] {
  const groups = new Map<string, Group>();
  let unitSeconds = Infinity;
  const add = (key: string, value: number, format: (value: number) => string) => {
    const group = groups.get(key) ?? { values: [], format };
    group.values.push(value);
    groups.set(key, group);
  };
  for (const value of values) {
    const quantity = quantityOf(value);
    if (!quantity) continue;
    if (quantity.kind === 'number') add('number', quantity.value, plainFormat);
    else if (quantity.kind === 'time') {
      // Shown in the smallest unit typed among them (1h + 30m = 90m).
      unitSeconds = Math.min(unitSeconds, quantity.unitSeconds);
      add('time', quantity.seconds, (seconds) => formatDuration(seconds, unitSeconds));
    } else {
      const { unit, prefix } = quantity;
      add(`unit:${prefix ? 'before' : 'after'}:${unit}`, quantity.value, (amount) => formatUnit(amount, unit, prefix));
    }
  }
  // Plain numbers first, the others in the order first selected.
  return [...groups.entries()]
    .sort(([a], [b]) => Number(b === 'number') - Number(a === 'number'))
    .map(([, group]) => group);
}

function totalsOf({ values, format }: Group): Totals {
  return {
    count: values.length,
    sum: sum(values),
    min: Math.min(...values),
    max: Math.max(...values),
    format,
  };
}

function triangularTotals(values: readonly unknown[]): TriangularTotals | null {
  const estimates = values.map(asTriangular).filter((estimate) => estimate !== null);
  if (estimates.length === 0) return null;
  const add = (part: (estimate: (typeof estimates)[number]) => number) => sum(estimates.map(part));
  return { count: estimates.length, min: add((e) => e.min), mode: add(modeOf), max: add((e) => e.max), mean: add(meanOf) };
}

export function selectionStats(values: readonly unknown[], plainFormat: (value: number) => string = formatNumber): SelectionStats {
  const filled = values.filter((value) => !isEmpty(value));
  const texts = filled.filter((value): value is string => typeof value === 'string' && quantityOf(value) === null);
  return {
    count: filled.length,
    totals: numberGroups(filled, plainFormat).map(totalsOf),
    triangular: triangularTotals(filled),
    words: texts.reduce((total, text) => total + (text.match(WORD)?.length ?? 0), 0),
    characters: texts.reduce((total, text) => total + [...text].length, 0),
  };
}

/** "Sum 90m (1h 30m) · Average 45m · Min 30m · Max 1h" (average / min / max only for two or more). */
function totalsText(totals: Totals, shown: ReadonlySet<StatKind>): string {
  const parts: string[] = [];
  if (shown.has('sum')) parts.push(`Sum ${totals.format(totals.sum)}`);
  if (totals.count > 1) {
    if (shown.has('average')) parts.push(`Average ${totals.format(dividedBy(totals.sum, totals.count))}`);
    if (shown.has('min')) parts.push(`Min ${totals.format(totals.min)}`);
    if (shown.has('max')) parts.push(`Max ${totals.format(totals.max)}`);
  }
  return parts.join(' · ');
}

/** "Sum 6 – 11 – 20 (mean 12.33)", and the same per estimate for the average. */
function triangularText(totals: TriangularTotals, shown: ReadonlySet<StatKind>): string {
  const estimate = (divisor: number) => {
    const [min, mode, max, mean] = [totals.min, totals.mode, totals.max, totals.mean].map((part) => formatNumber(dividedBy(part, divisor)));
    return `${min} – ${mode} – ${max} (mean ${mean})`;
  };
  const parts: string[] = [];
  if (shown.has('sum')) parts.push(`Sum ${estimate(1)}`);
  if (shown.has('average') && totals.count > 1) parts.push(`Average ${estimate(totals.count)}`);
  return parts.join(' · ');
}

/** The totals of every kind of number among the values, one text each (none when there is nothing to show). */
export function numberStatsTexts(stats: SelectionStats, shown: readonly StatKind[]): string[] {
  const kinds = new Set(shown);
  return [
    ...stats.totals.map((totals) => totalsText(totals, kinds)),
    ...(stats.triangular ? [triangularText(stats.triangular, kinds)] : []),
  ].filter(Boolean);
}

/** "Words 12 · Characters 70" for the text, or nothing when there is none. */
function textStatsText(stats: SelectionStats, shown: ReadonlySet<StatKind>): string {
  if (stats.characters === 0) return '';
  const parts: string[] = [];
  if (shown.has('words')) parts.push(`Words ${formatNumber(stats.words)}`);
  if (shown.has('characters')) parts.push(`Characters ${formatNumber(stats.characters)}`);
  return parts.join(' · ');
}

/**
 * The bottom bar's line for selected cells: the totals, the count, then words and characters. With `single` (one
 * cell) no totals or count, as for one value they say nothing new.
 */
export function selectionStatsText(stats: SelectionStats, shown: readonly StatKind[], single = false): string {
  const kinds = new Set(shown);
  const text = textStatsText(stats, kinds);
  if (single) return text;
  return [
    ...numberStatsTexts(stats, shown),
    kinds.has('count') ? `Count ${stats.count}` : '',
    text,
  ].filter(Boolean).join(' · ');
}
