import { minus, plus, times } from '../../utils/decimal';

/** Where the fill handle was dragged to: a row below the block, or a column right of it. */
export type FillTarget = { rowIndex: number } | { columnIndex: number };

export type NumberSeries = { last: number; step: number };

/**
 * Numbers in even steps (at least two, e.g. 1, 2 or 0.1, 0.2, 0.3) continue as a series when filled, as in Google
 * Sheets; anything else (one value, text, uneven steps, a step of 0) is repeated instead (null).
 */
export function numberSeries(values: unknown[]): NumberSeries | null {
  if (values.length < 2 || !values.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  const numbers = values as number[];
  const step = minus(numbers[1], numbers[0]);
  if (step === 0 || numbers.some((value, index) => index > 0 && minus(value, numbers[index - 1]) !== step)) return null;
  return { last: numbers[numbers.length - 1], step };
}

/** The series' value `ahead` steps after its last one (1: the next). */
export const seriesValue = ({ last, step }: NumberSeries, ahead: number): number => plus(last, times(step, ahead));
