/**
 * What the bottom bar says about the selected cells, as in Google Sheets: how many hold something, and for the
 * numbers among them their sum, average, minimum and maximum.
 */
export type SelectionStats = {
  /** Cells holding a value (empty ones are not counted). */
  count: number;
  /** Cells holding a number; the rest is only there when there is at least one. */
  numbers: number;
  sum?: number;
  average?: number;
  min?: number;
  max?: number;
};

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

export function selectionStats(values: readonly unknown[]): SelectionStats {
  const filled = values.filter((value) => !isEmpty(value));
  const numbers = filled.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (numbers.length === 0) return { count: filled.length, numbers: 0 };
  const sum = numbers.reduce((total, value) => total + value, 0);
  return {
    count: filled.length,
    numbers: numbers.length,
    sum,
    average: sum / numbers.length,
    min: Math.min(...numbers),
    max: Math.max(...numbers),
  };
}

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** "Sum 42 · Average 10.5 · Min 1 · Max 20 · Count 4" (only Count when nothing is a number). */
export function selectionStatsText(stats: SelectionStats): string {
  const count = `Count ${stats.count}`;
  if (stats.numbers === 0 || stats.sum === undefined) return count;
  const parts = [`Sum ${NUMBER.format(stats.sum)}`];
  if (stats.numbers > 1) {
    parts.push(`Average ${NUMBER.format(stats.average ?? 0)}`, `Min ${NUMBER.format(stats.min ?? 0)}`, `Max ${NUMBER.format(stats.max ?? 0)}`);
  }
  return [...parts, count].join(' · ');
}
