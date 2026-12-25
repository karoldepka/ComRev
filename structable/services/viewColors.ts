/**
 * Colors of a column's cells by their values (Sheets' conditional formatting): a column's rules, each a condition
 * written as a validation rule (services/validation.ts: `>100`, `in done|ok`, `<today`, `contains urgent`, `empty`)
 * and a color. The first rule whose condition holds colors the cell. An empty cell is colored only by a rule
 * about emptiness (`empty`, `required`, `not empty`): others say what a filled cell looks like.
 *
 * A column may also shade its numbers from low to high (a color scale), where no rule colors them.
 *
 * A column's colors are a setting of the view per column (services/viewColumnOptions.ts: `column_color__<column id>` =
 * the rules and scale as JSON), kept in the view's `view_options.column_colors`.
 */
import type { ViewOptions } from '../types/table';
import logger from '../utils/logger';
import { compileRule, isEmptyValue, type CellRow } from './validation';
import { columnOptionsOf } from './viewColumnOptions';
import { numericValue } from './viewFormats';

/** The colors a rule can give, as tints of the theme (light and dark): see `.cell-color-<name>` in globals.css. */
export const CELL_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export type CellColor = typeof CELL_COLORS[number];

export type ColorRule = { when: string; color: CellColor };
/** Shades of a column's numbers from its lowest (`low`) to its highest (`high`), as Sheets' color scale. */
export type ColorScale = { low: CellColor; high: CellColor };
/** A column's colors: its rules (checked first) and its scale (for numbers no rule colors). */
export type ColumnColors = { rules: ColorRule[]; scale?: ColorScale };

const NO_COLORS: ColumnColors = { rules: [] };

const isColor = (value: unknown): value is CellColor => CELL_COLORS.includes(value as CellColor);

/** The colors as stored (null when there are none, which removes them). */
export function columnColorsText({ rules, scale }: ColumnColors): string | null {
  const kept = rules.filter((rule) => rule.when.trim()).map(({ when, color }) => ({ when: when.trim(), color }));
  if (kept.length === 0 && !scale) return null;
  return JSON.stringify(scale ? { rules: kept, scale: { low: scale.low, high: scale.high } } : { rules: kept });
}

function parseRules(list: unknown): ColorRule[] {
  if (!Array.isArray(list)) throw new Error('no list of rules');
  return list.flatMap((rule: unknown) => {
    const { when, color } = (rule ?? {}) as { when?: unknown; color?: unknown };
    return typeof when === 'string' && when.trim() && isColor(color) ? [{ when, color }] : [];
  });
}

/** Colors as stored (a list of rules, or rules and a scale), read tolerantly: what cannot be read is logged and left out. */
function parseColumnColors(text: string, columnId: string): ColumnColors {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return { rules: parseRules(parsed) };
    const { rules, scale } = (parsed ?? {}) as { rules?: unknown; scale?: { low?: unknown; high?: unknown } };
    const readScale = scale && isColor(scale.low) && isColor(scale.high) ? { low: scale.low, high: scale.high } : undefined;
    return { rules: parseRules(rules ?? []), ...(readScale ? { scale: readScale } : {}) };
  } catch (error) {
    logger.warn({ error: String(error), columnId, text }, 'colors of a column: unreadable, none applied');
    return NO_COLORS;
  }
}

/** A column's colors (none when it has none, or when what is stored cannot be read: that is logged). */
export function columnColorsOf(options: ViewOptions | null | undefined, columnId: string): ColumnColors {
  const text = options?.column_colors?.[columnId];
  return text ? parseColumnColors(text, columnId) : NO_COLORS;
}

/** Whether the condition holds for the value (false when it does not parse: its editor says why). */
export function colorRuleHolds(when: string, value: unknown, row: CellRow): boolean {
  const compiled = compileRule(when);
  if (!compiled.ok) return false;
  if (isEmptyValue(value) && !compiled.judgesEmpty) return false;
  return compiled.check(value, { row });
}

/** The color of a cell: its column's first rule that holds; undefined when none does. */
export function cellColor(rules: readonly ColorRule[], value: unknown, row: CellRow): CellColor | undefined {
  return rules.find((rule) => colorRuleHolds(rule.when, value, row))?.color;
}

/** The columns with colors, by column id (columns without any are left out). */
export function viewColumnColors(options: ViewOptions | null | undefined): Map<string, ColumnColors> {
  return columnOptionsOf(options, 'column_colors', (text, columnId) => {
    const colors = parseColumnColors(text, columnId);
    return colors.rules.length > 0 || colors.scale ? colors : undefined;
  });
}

/** The lowest and highest of the numbers among `values` (null with fewer than two different ones: nothing to shade). */
export function scaleRange(values: readonly unknown[]): { min: number; max: number } | null {
  const numbers = values.map(numericValue).filter((value): value is number => value !== undefined);
  if (numbers.length === 0) return null;
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  return max > min ? { min, max } : null;
}

/** Steps a shade is rounded to (fewer distinct backgrounds; no visible banding at this many). */
const SCALE_STEPS = 20;

/** A number's shade on the scale (a CSS color: the low color mixed into the high one); undefined for other values. */
export function scaleShade(scale: ColorScale, value: unknown, range: { min: number; max: number } | null): string | undefined {
  const number = numericValue(value);
  if (number === undefined || !range) return undefined;
  const share = Math.round(((number - range.min) / (range.max - range.min)) * SCALE_STEPS) / SCALE_STEPS;
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return `color-mix(in oklab, var(--cell-${scale.high}) ${percent}%, var(--cell-${scale.low}))`;
}
