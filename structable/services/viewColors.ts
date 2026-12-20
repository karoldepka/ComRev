/**
 * Colors of a column's cells by their values (Sheets' conditional formatting): a column's rules, each a condition
 * written as a validation rule (services/validation.ts: `>100`, `in done|ok`, `<today`, `contains urgent`, `empty`)
 * and a color. The first rule whose condition holds colors the cell. An empty cell is colored only by a rule
 * about emptiness (`empty`, `required`, `not empty`): others say what a filled cell looks like.
 *
 * A column's rules travel as one cell of the view's row in the `tables` registry, `column_color__<column id>` = the
 * rules as JSON (null removes them), kept in the view's `view_options.column_colors`.
 */
import type { ViewOptions } from '../types/table';
import logger from '../utils/logger';
import { compileRule, isEmptyValue, type CellRow } from './validation';

/** The colors a rule can give, as tints of the theme (light and dark): see `.cell-color-<name>` in globals.css. */
export const CELL_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export type CellColor = typeof CELL_COLORS[number];

export type ColorRule = { when: string; color: CellColor };

const PREFIX = 'column_color__';

export const viewColorField = (columnId: string): string => `${PREFIX}${columnId}`;

/** The column whose colors a `column_color__<column id>` field sets; undefined for any other field. */
export function parseViewColorField(field: string): string | undefined {
  return field.startsWith(PREFIX) && field.length > PREFIX.length ? field.slice(PREFIX.length) : undefined;
}

const isColor = (value: unknown): value is CellColor => CELL_COLORS.includes(value as CellColor);

/** The rules as stored (null when there are none, which removes them). */
export function colorRulesText(rules: readonly ColorRule[]): string | null {
  const kept = rules.filter((rule) => rule.when.trim());
  return kept.length > 0 ? JSON.stringify(kept.map(({ when, color }) => ({ when: when.trim(), color }))) : null;
}

/** A column's rules ([] when it has none, or when what is stored cannot be read: that is logged). */
export function colorRulesOf(options: ViewOptions | null | undefined, columnId: string): ColorRule[] {
  const text = options?.column_colors?.[columnId];
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('not a list');
    return parsed.flatMap((rule: unknown) => {
      const { when, color } = (rule ?? {}) as { when?: unknown; color?: unknown };
      return typeof when === 'string' && when.trim() && isColor(color) ? [{ when, color }] : [];
    });
  } catch (error) {
    logger.warn({ error: String(error), columnId, text }, 'colors of a column: unreadable rules, none applied');
    return [];
  }
}

/** Options with a column's color rules set, or removed when `text` is null / blank (as the backend stores it). */
export function withViewColors<T extends ViewOptions>(options: T, columnId: string, text: string | null): T {
  const { [columnId]: _previous, ...rest } = options.column_colors ?? {};
  return { ...options, column_colors: text?.trim() ? { ...rest, [columnId]: text } : rest };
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

/** The columns with color rules, by column id (columns without any are left out). */
export function viewColorRules(options: ViewOptions | null | undefined): Map<string, ColorRule[]> {
  return new Map(Object.keys(options?.column_colors ?? {})
    .map((columnId) => [columnId, colorRulesOf(options, columnId)] as const)
    .filter(([, rules]) => rules.length > 0));
}
