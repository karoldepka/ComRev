/** Where the fill handle was dragged to: a row below the block, or a column right of it. */
export type FillTarget = { rowIndex: number } | { columnIndex: number };

/**
 * Numbers in even steps (at least two, e.g. 1, 2 or 10, 20, 30) continue as a series when filled, as in Google
 * Sheets; anything else (one value, text, uneven steps, a step of 0) is repeated instead (null).
 */
export function numberSeries(values: unknown[]): { last: number; step: number } | null {
  if (values.length < 2 || !values.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  const numbers = values as number[];
  const step = numbers[1] - numbers[0];
  if (step === 0 || numbers.some((value, index) => index > 0 && value - numbers[index - 1] !== step)) return null;
  return { last: numbers[numbers.length - 1], step };
}
