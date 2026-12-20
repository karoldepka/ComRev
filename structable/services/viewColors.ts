/**
 * Colors of a column's cells by their values (Sheets' conditional formatting): a column's rules, each a condition
 * written as a validation rule (services/validation.ts: `>100`, `in done|ok`, `<today`, `contains urgent`, `empty`)
 * and a color. The first rule whose condition holds colors the cell. An empty cell is colored only by a rule
 * about emptiness (`empty`, `required`, `not empty`): others say what a filled cell looks like.
 *
 * A column's rules are a setting of the view per column (services/viewColumnOptions.ts: `column_color__<column id>` =
 * the rules as JSON), kept in the view's `view_options.column_colors`.
 */
import type { ViewOptions } from '../types/table';
import logger from '../utils/logger';
import { compileRule, isEmptyValue, type CellRow } from './validation';
import { columnOptionsOf } from './viewColumnOptions';

/** The colors a rule can give, as tints of the theme (light and dark): see `.cell-color-<name>` in globals.css. */
export const CELL_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export type CellColor = typeof CELL_COLORS[number];

export type ColorRule = { when: string; color: CellColor };

const isColor = (value: unknown): value is CellColor => CELL_COLORS.includes(value as CellColor);

/** The rules as stored (null when there are none, which removes them). */
export function colorRulesText(rules: readonly ColorRule[]): string | null {
  const kept = rules.filter((rule) => rule.when.trim());
  return kept.length > 0 ? JSON.stringify(kept.map(({ when, color }) => ({ when: when.trim(), color }))) : null;
}

/** Rules as stored, read tolerantly (what cannot be read is logged and left out). */
function parseColorRules(text: string, columnId: string): ColorRule[] {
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

/** A column's rules ([] when it has none, or when what is stored cannot be read: that is logged). */
export function colorRulesOf(options: ViewOptions | null | undefined, columnId: string): ColorRule[] {
  const text = options?.column_colors?.[columnId];
  return text ? parseColorRules(text, columnId) : [];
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
  return columnOptionsOf(options, 'column_colors', (text, columnId) => {
    const rules = parseColorRules(text, columnId);
    return rules.length > 0 ? rules : undefined;
  });
}
