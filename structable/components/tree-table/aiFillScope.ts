/**
 * What an AI fill covers: the selected cells (2 or more), else every node shown, in the columns it can fill; and
 * the table's columns and nodes as the model sees them (services/aiFill/prompts.ts).
 */
import type { ColumnDataType } from '../AddColumnDialog';
import { ratingMaxOf } from '../RatingStars';
import type { AiColumn, AiColumnKind, AiNode, NewColumnSpec } from '../../services/aiFill/prompts';
import type { DataRow } from '../../types/table';
import { FULL_NAME_COL_ID, isBooleanColumn, isNumberColumn, isRatingColumn, isTimestampColumn, type Column, type TreeRow } from './columns';
import { isTriangularTypes } from './triangular';
import { cellOfKey } from './tablePresence';
import { importableColumns } from './useImportFile';

/** Known cells given to the model about a node: enough to tell it apart, little enough for a small model. */
const MAX_KNOWN_CELLS = 12;
const MAX_KNOWN_CHARS = 200;

/** What the model can write into a column: its values read from text (parseCellText); null: not this one. */
export function aiColumnKind(column: Column): AiColumnKind | null {
  if (column.id === FULL_NAME_COL_ID || column.isGroup || isTriangularTypes(column.types)) return null;
  if (!importableColumns([column]).length) return null;
  if (isBooleanColumn(column)) return 'yes/no';
  if (isRatingColumn(column)) return 'rating';
  if (isNumberColumn(column)) return 'number';
  if (isTimestampColumn(column)) return 'date';
  return 'text';
}

export function aiColumnsOf(columns: readonly Column[], descriptionOf: (columnId: string) => string | undefined): AiColumn[] {
  return columns.flatMap((column) => {
    const kind = aiColumnKind(column);
    if (!kind) return [];
    const description = descriptionOf(column.id)?.trim();
    return [{
      id: column.id, name: column.label, kind,
      ...(description ? { description } : {}),
      ...(kind === 'rating' ? { ratingMax: ratingMaxOf(column.types) } : {}),
    }];
  });
}

/** The type a suggested column is made with. */
export const columnTypeOfKind = (kind: NewColumnSpec['kind']): ColumnDataType =>
  ({ text: 'text', number: 'number', 'yes/no': 'boolean', date: 'timestamp' } as const)[kind];

/** A node as the model sees it: its name, where it is (ancestors' names) and its other cells as text. */
export function aiNodeOf(rowId: string, row: DataRow, path: string[], columns: readonly Column[], textOf: (row: DataRow, column: Column) => string, nameOf: (row: DataRow) => string): AiNode {
  const known = columns
    .filter((column) => column.id !== FULL_NAME_COL_ID)
    .map((column) => ({ column: column.label, text: textOf(row, column).replace(/\s+/g, ' ').trim().slice(0, MAX_KNOWN_CHARS) }))
    .filter((cell) => cell.text !== '')
    .slice(0, MAX_KNOWN_CELLS);
  return { id: rowId, name: nameOf(row), path, known };
}

export type AiFillScope = { treeRows: TreeRow[]; columns: Column[]; selected: boolean };

/** The selected cells' nodes and columns (2 or more cells), else all the nodes shown in all the columns shown. */
export function aiFillScope(selectedKeys: readonly string[], treeRows: readonly TreeRow[], columns: readonly Column[]): AiFillScope {
  const cells = selectedKeys.map(cellOfKey).filter((cell): cell is NonNullable<typeof cell> => cell !== null);
  if (cells.length < 2) return { treeRows: [...treeRows], columns: [...columns], selected: false };
  const rowIds = new Set(cells.map((cell) => cell.rowId));
  const columnIds = new Set(cells.map((cell) => cell.colId));
  const selectedColumns = columns.filter((column) => columnIds.has(column.id) && aiColumnKind(column));
  const shown = treeRows.filter((treeRow, index) => rowIds.has(treeRow.rowId)
    && treeRows.findIndex((other) => other.rowId === treeRow.rowId) === index);
  // Only names or row numbers selected: the whole nodes, in every column shown.
  return { treeRows: shown, columns: selectedColumns.length > 0 ? selectedColumns : [...columns], selected: true };
}

/** "the 3 selected nodes, in Stars, License and 2 more". */
export function aiFillScopeText(nodes: number, columnNames: string[], selected: boolean): string {
  if (columnNames.length === 0) return 'no column here takes values the AI can write (add columns, or show some)';
  const shownNames = columnNames.slice(0, 3).join(', ');
  const more = columnNames.length > 3 ? ` and ${columnNames.length - 3} more` : '';
  const which = nodes === 1 ? 'the node' : `the ${nodes.toLocaleString()} ${selected ? 'selected' : 'shown'} nodes`;
  return `${which}, in ${shownNames}${more}`;
}
