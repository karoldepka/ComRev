import type { NodeClipboard } from '../../services/appClipboard';
import { rowsClipboard } from '../../services/importFile';
import type { DataRow } from '../../types/table';
import type { Column } from './columns';
import { listed } from './nesting';
import { nameKey, type ParsedLink } from './referenceText';

/** A row of the file that is not added: the required attributes it has no value for, and its cells that could not be read. */
export type LeftOutRow = { cells: string[]; missing: string[]; unread: string[] };

export type ImportRead = {
  /** The rows that can be added, as copied nodes; null: none. */
  clipboard: NodeClipboard | null;
  leftOut: LeftOutRow[];
  /** Cells of the added rows that could not be read (they stay empty). */
  unread: string[];
};

type FileCells = {
  rows: readonly string[][];
  /** The column each file column goes into (null: nowhere). */
  targetIds: readonly (string | null)[];
  columnById: ReadonlyMap<string, Column>;
  readCell: (column: Column, text: string) => ParsedLink;
};

type Source = FileCells & {
  tableId: string;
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

/** Where a node that a column's cell names is made: as an item of a class, in that class's table. */
export type NewNodePlace = { classId: string; classLabel: string; tableId: string };
/** A node that the file names and nobody has. */
export type MissingNode = NewNodePlace & { id: string; name: string };

/** The nodes that the file's links name and nobody has, each once, where they can be made (`placeFor`). */
export function missingNodes({ rows, targetIds, columnById, readCell }: FileCells, placeFor: (column: Column) => NewNodePlace | null, newId: () => string): MissingNode[] {
  const missing = new Map<string, MissingNode>();
  targetIds.forEach((columnId, index) => {
    const column = columnId === null ? undefined : columnById.get(columnId);
    const place = column && placeFor(column);
    if (!column || !place) return;
    for (const cells of rows) {
      for (const name of readCell(column, cells[index] ?? '').unknownNames ?? []) {
        const key = `${place.classId}/${nameKey(name)}`;
        if (!missing.has(key)) missing.set(key, { ...place, id: newId(), name });
      }
    }
  });
  return [...missing.values()];
}

/** Those of `nodes` that a copied node links to. */
export function linkedFrom<Node extends { id: string }>(clipboard: NodeClipboard | null, nodes: readonly Node[]): Node[] {
  const linked = new Set(clipboard?.nodes.flatMap((node) => Object.values(node).flat()));
  return nodes.filter((node) => linked.has(node.id));
}

/** Missing nodes in words, by class: '"Ana", "Ola" (Human)'. */
export function missingInWords(nodes: readonly MissingNode[]): string {
  const classes = [...new Set(nodes.map((node) => node.classId))];
  return classes.map((classId) => {
    const ofClass = nodes.filter((node) => node.classId === classId);
    return `${examplesOf(ofClass.map((node) => `“${node.name}”`))} (${ofClass[0].classLabel})`;
  }).join(', ');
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
