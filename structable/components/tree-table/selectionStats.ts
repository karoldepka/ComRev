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
  /** Words and characters in the text among them (as Google Docs' word count); 0 when none is text. */
  words: number;
  characters: number;
};

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/** Words and characters of the text values (already plain text: no formatting tags). */
function textCounts(texts: readonly string[]) {
  return {
    words: texts.reduce((total, text) => total + (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu)?.length ?? 0), 0),
    characters: texts.reduce((total, text) => total + [...text].length, 0),
  };
}

export function selectionStats(values: readonly unknown[]): SelectionStats {
  const filled = values.filter((value) => !isEmpty(value));
  const numbers = filled.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const text = textCounts(filled.filter((value): value is string => typeof value === 'string'));
  if (numbers.length === 0) return { count: filled.length, numbers: 0, ...text };
  const sum = numbers.reduce((total, value) => total + value, 0);
  return {
    ...text,
    count: filled.length,
    numbers: numbers.length,
    sum,
    average: sum / numbers.length,
    min: Math.min(...numbers),
    max: Math.max(...numbers),
  };
}

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** "Words 12 · Characters 70" for the text among the cells, or nothing when none is text. */
function textStatsParts(stats: SelectionStats): string[] {
  if (stats.characters === 0) return [];
  return [`Words ${NUMBER.format(stats.words)}`, `Characters ${NUMBER.format(stats.characters)}`];
}

/**
 * "Sum 42 · Average 10.5 · Min 1 · Max 20 · Count 4", then the words and characters of any text; with `single`
 * (one cell) only the words and characters, as a count of 1 says nothing.
 */
export function selectionStatsText(stats: SelectionStats, single = false): string {
  const text = textStatsParts(stats);
  if (single) return text.join(' · ');
  const parts: string[] = [];
  if (stats.numbers > 0 && stats.sum !== undefined) {
    parts.push(`Sum ${NUMBER.format(stats.sum)}`);
    if (stats.numbers > 1) {
      parts.push(`Average ${NUMBER.format(stats.average ?? 0)}`, `Min ${NUMBER.format(stats.min ?? 0)}`, `Max ${NUMBER.format(stats.max ?? 0)}`);
    }
  }
  return [...parts, `Count ${stats.count}`, ...text].join(' · ');
}
