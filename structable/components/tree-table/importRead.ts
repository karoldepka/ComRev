import type { NodeClipboard } from '../../services/appClipboard';
import { rowsClipboard } from '../../services/importFile';
import type { DataRow } from '../../types/table';
import type { ParsedCell } from './cellText';
import type { Column } from './columns';
import { listed } from './nesting';

/** A row of the file that is not added: the required attributes it has no value for, and its cells that could not be read. */
export type LeftOutRow = { cells: string[]; missing: string[]; unread: string[] };

export type ImportRead = {
  /** The rows that can be added, as copied nodes; null: none. */
  clipboard: NodeClipboard | null;
  leftOut: LeftOutRow[];
  /** Cells of the added rows that could not be read (they stay empty). */
  unread: string[];
};

type Source = {
  rows: readonly string[][];
  /** The column each file column goes into (null: nowhere). */
  targetIds: readonly (string | null)[];
  tableId: string;
  columnById: ReadonlyMap<string, Column>;
  readCell: (column: Column, text: string) => ParsedCell;
  /** For each node to be made: the required attributes it has no value for. */
  lackingIn: (clipboard: NodeClipboard) => Column[][];
};

/** A spreadsheet's rows as nodes, those without a required value left out. */
export function readImportRows({ rows, targetIds, tableId, columnById, readCell, lackingIn }: Source): ImportRead {
  const unreadIn = rows.map((): string[] => []);
  const all = rowsClipboard(rows, targetIds, tableId, (columnId, text, row) => {
    const column = columnById.get(columnId);
    if (!column) return text;
    const parsed = readCell(column, text);
    if (parsed.ok) return parsed.value;
    unreadIn[row].push(`"${text.trim()}" in ${column.label}`);
    return undefined;
  });
  if (!all) return { clipboard: null, leftOut: [], unread: [] };
  const lacking = lackingIn(all);
  const isAdded = (row: number) => lacking[row].length === 0;
  const nodes: DataRow[] = all.nodes.filter((_, row) => isAdded(row));
  return {
    clipboard: nodes.length === 0 ? null : { ...all, nodes, rootIds: nodes.map((node) => String(node['id'])) },
    leftOut: rows.flatMap((cells, row) => (isAdded(row) ? [] : [{ cells: [...cells], missing: lacking[row].map((column) => column.label), unread: unreadIn[row] }])),
    unread: unreadIn.flatMap((cells, row) => (isAdded(row) ? cells : [])),
  };
}

const EXAMPLES = 3;
/** The first few, "…" when there are more. */
export const examplesOf = (texts: readonly string[]) => `${texts.slice(0, EXAMPLES).join(', ')}${texts.length > EXAMPLES ? '…' : ''}`;

/** Why these rows are left out: "no Person or Amount, which is required here (could not read: "Ana" in Person)". */
export function whyLeftOut(rows: readonly LeftOutRow[]): string {
  const missing = [...new Set(rows.flatMap((row) => row.missing))];
  const unread = rows.flatMap((row) => row.unread);
  return `no ${listed(missing, 'or')}, which is required here${unread.length > 0 ? ` (could not read: ${examplesOf(unread)})` : ''}`;
}
