import { isEmptyValue } from '../../services/validation';
import type { DataRow } from '../../types/table';
import type { Column } from './columns';
import { cellRuleValue } from './useCellRules';

/** Whether a node like `row` has the column's attribute (none of another class is asked of it). */
type HasAttribute = (row: DataRow, columnId: string) => boolean;

const NOT_COMPUTED = new Map<string, (row: DataRow) => unknown>();

const isRequiredOf = (column: Column, row: DataRow, hasAttribute: HasAttribute): boolean =>
  Boolean(column.required) && hasAttribute(row, column.matrix?.columnId ?? column.id);

/** Empty as its cell is marked for it (useCellRules). */
const isEmptyIn = (row: DataRow, column: Column): boolean => isEmptyValue(cellRuleValue(row, column, NOT_COMPUTED));

/** The required attributes in which the node has no value. */
export const missingRequired = (columns: readonly Column[], row: DataRow, hasAttribute: HasAttribute): Column[] =>
  columns.filter((column) => isRequiredOf(column, row, hasAttribute) && isEmptyIn(row, column));

/**
 * Why the node can't be saved as `after` (it as `before` with one cell changed), in words; null: it can. A required
 * value may be changed, not taken away; one that is missing already (from before it was required) holds nothing up.
 */
export function whyNotEmptied(column: Column | undefined, before: DataRow, after: DataRow, hasAttribute: HasAttribute): string | null {
  if (!column || !isRequiredOf(column, before, hasAttribute)) return null;
  return isEmptyIn(after, column) && !isEmptyIn(before, column) ? `${column.label} is required: change it, but don’t leave it empty.` : null;
}

/**
 * Why these nodes can't be copied, in words (naming the first of them); null: they can. Not asked of matrix attributes:
 * their values are not copied with a node.
 */
export function whyNotCopied(
  columns: readonly Column[], nodes: readonly DataRow[], hasAttribute: HasAttribute, titleOf: (row: DataRow) => string,
): string | null {
  const copied = columns.filter((column) => !column.matrix);
  for (const node of nodes) {
    const missing = missingRequired(copied, node, hasAttribute);
    if (missing.length > 0) return `“${titleOf(node)}” has no ${missing.map((column) => column.label).join(', ')}, which is required here: fill it in first.`;
  }
  return null;
}
