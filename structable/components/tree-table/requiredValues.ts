import { isEmptyValue } from '../../services/validation';
import type { ApiCustomColumn, DataRow } from '../../types/table';
import { CLASSES_COL_ID, FULL_NAME_COL_ID, type Column } from './columns';
import { attributeCheck } from './itemAttributes';
import { isMatrixTypes } from './matrix';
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
 * What nodes made without the Add dialog (copied, imported, by the AI) are asked for: their required attributes without
 * a value. Not those of a matrix (its values are not given with a node there; they are marked) or calculated.
 */
export function requiredCheck(columns: readonly Column[], hasAttribute: HasAttribute): (node: DataRow) => Column[] {
  const asked = columns.filter((column) => column.required && !column.matrix && !column.formula);
  return (node) => missingRequired(asked, node, hasAttribute);
}

/** What a new item of a class must have besides its name, by the columns of the class's own table: their names. */
export function requiredOfNewItem(columns: readonly ApiCustomColumn[], classId: string, classRows: DataRow[]): string[] {
  const has = attributeCheck({ viewId: classId, viewClassIds: [classId], classRows });
  const item: DataRow = { [CLASSES_COL_ID]: [classId] };
  return columns
    .filter((column) => column.required && column.id !== FULL_NAME_COL_ID && !column.expression && !isMatrixTypes(column.types) && has(item, column))
    .map((column) => column.title || column.id);
}

/**
 * Why the node can't be saved as `after` (it as `before` with one cell changed), in words; null: it can. A required
 * value may be changed, not taken away; one that is missing already (from before it was required) holds nothing up.
 */
export function whyNotEmptied(column: Column | undefined, before: DataRow, after: DataRow, hasAttribute: HasAttribute): string | null {
  if (!column || !isRequiredOf(column, before, hasAttribute)) return null;
  return isEmptyIn(after, column) && !isEmptyIn(before, column) ? `${column.label} is required: change it, but don’t leave it empty.` : null;
}

/** Why these nodes can't be copied, in words (naming the first of them); null: they can. */
export function whyNotCopied(
  nodes: readonly DataRow[], lacking: (node: DataRow) => Column[], titleOf: (row: DataRow) => string,
): string | null {
  for (const node of nodes) {
    const missing = lacking(node);
    if (missing.length > 0) return `“${titleOf(node)}” has no ${missing.map((column) => column.label).join(', ')}, which is required here: fill it in first.`;
  }
  return null;
}
