import type { DataRow } from '../../types/table';
import { NOT_COPIED_FIELDS } from '../../services/rowTree';
import { isEmptyValue } from '../../services/validation';
import { cellCopyText, cellEditText } from './cellText';
import { CLASSES_COL_ID, FULL_NAME_COL_ID, isTimestampColumn, PARENT_CHILD_FIELD_ID, type Column } from './columns';

/** An attribute of a node as words, to read (not edit): its name and what it holds. */
export type AttributeValue = { columnId: string; label: string; text: string };

/**
 * A node's attributes with their values in words, in the table's order, and the names of those it leaves empty:
 * every value column it has (formulas' results too), not its name, classes, children or the app's own fields.
 */
export function nodeAttributeValues(columns: readonly Column[], row: DataRow, read: {
  hasAttribute: (row: DataRow, columnId: string) => boolean;
  /** What the cell shows (a formula's result; a link's node names). */
  valueOf: (row: DataRow, column: Column) => unknown;
  nameOfNode: (id: string) => string | undefined;
}): { filled: AttributeValue[]; empty: string[] } {
  const structure = new Set([FULL_NAME_COL_ID, CLASSES_COL_ID, PARENT_CHILD_FIELD_ID, ...NOT_COPIED_FIELDS]);
  const filled: AttributeValue[] = [];
  const empty: string[] = [];
  for (const column of columns) {
    if (structure.has(column.id) || column.isGroup || column.matrix || !read.hasAttribute(row, column.id)) continue;
    const value = read.valueOf(row, column);
    const text = isEmptyValue(value) ? ''
      : isTimestampColumn(column) ? cellEditText(column, value) : cellCopyText(value, read.nameOfNode, column);
    if (text) filled.push({ columnId: column.id, label: column.label, text });
    else empty.push(column.label);
  }
  return { filled, empty };
}
