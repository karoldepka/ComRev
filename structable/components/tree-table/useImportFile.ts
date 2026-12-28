import { useCallback } from 'react';
import { toast } from 'sonner';
import type { NodeClipboard } from '../../services/appClipboard';
import type { ImportTarget } from '../../services/importFile';
import { toTsv } from '../../services/tsv';
import type { DataRow } from '../../types/table';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';
import type { ParsedCell } from './cellText';
import { CLASSES_COL_ID, isFileColumn, isReferenceColumn, PARENT_CHILD_FIELD_ID, type Column } from './columns';
import { examplesOf, readImportRows, whyLeftOut, type ImportRead, type LeftOutRow } from './importRead';
import { listed } from './nesting';
import { useMakeColumn, type ColumnMakerOptions } from './useMakeColumn';

type RowsPlan = { kind: 'rows'; fileName: string; headers: string[]; rows: string[][]; targets: ImportTarget[]; numberColumns: boolean[] };
/** What the import dialog asks for: spreadsheet rows into columns, or an outline's nodes. */
export type ImportPlan = RowsPlan | { kind: 'outline'; fileName: string; clipboard: NodeClipboard };

/** What an import would do: how many rows or nodes it adds, those it leaves out, and why it can't be done at all. */
export type ImportCheck = { count: number; leftOut: LeftOutRow[]; whyNot: string | null };

const holdsStoredValues = (column: Column) => !column.readOnly && !column.formula && !column.matrix && column.id !== CLASSES_COL_ID;

/** Columns that text can be written into: ones holding typed values (not formulas, links, files, classes or matrices). */
export function importableColumns(columns: readonly Column[]): Column[] {
  return columns.filter((column) => holdsStoredValues(column) && !isReferenceColumn(column) && !isFileColumn(column));
}

/** Columns a file column can go into: those, and links to nodes (by the nodes' names). */
export function importTargetColumns(columns: readonly Column[]): Column[] {
  const typed = new Set(importableColumns(columns));
  return columns.filter((column) => typed.has(column) || (holdsStoredValues(column) && isReferenceColumn(column) && column.id !== PARENT_CHILD_FIELD_ID));
}

type Options = ColumnMakerOptions & {
  allLeafColumns: readonly Column[];
  /** The node the view is zoomed into (imported nodes go inside it), or null. */
  zoomRowId: string | null;
  importNodes: (clipboard: NodeClipboard, parentId: string | null, label: string) => void;
  /** The nodes as they would be made there: with the classes they get. */
  nodesAsMade: (clipboard: NodeClipboard, parentId: string | null) => DataRow[];
  /** The required attributes a node to be made has no value for. */
  lackingRequired: (node: DataRow) => Column[];
  /** A cell's text as its column's value (a link: the node of that name). */
  readCell: (column: Column, text: string) => ParsedCell;
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function copyRows(rows: string[][]) {
  navigator.clipboard.writeText(toTsv(rows))
    .then(() => toast.success('Copied: paste them into a spreadsheet, or here'))
    .catch((error: unknown) => {
      logger.error({ error: String(error), rows: rows.length }, 'import: could not copy the rows left out');
      showProblem('Could not copy the rows that were left out', error);
    });
}

/**
 * Runs an import: new columns first (queued before the nodes that fill them), then the nodes, one undoable step. A row
 * without a value required here is left out; `check` says so beforehand.
 */
export function useImportFile({
  api, tableId, ownerId, allLeafColumns, zoomRowId, setCustomColumns, insertColumnAfter, importNodes, nodesAsMade, lackingRequired, readCell,
}: Options) {
  const makeColumn = useMakeColumn({ api, tableId, ownerId, setCustomColumns, insertColumnAfter });
  /** A new column for a file column (a number column when all its cells are numbers), shown at once, then queued. */
  const createColumn = useCallback((title: string, isNumber: boolean, afterId: string | null): Column =>
    makeColumn(title, isNumber ? 'number' : 'text', afterId, null, 'import'), [makeColumn]);

  const lackingIn = useCallback((clipboard: NodeClipboard) => nodesAsMade(clipboard, zoomRowId).map(lackingRequired), [nodesAsMade, zoomRowId, lackingRequired]);
  const read = useCallback((plan: RowsPlan, targetIds: (string | null)[], madeColumns: readonly Column[]): ImportRead => readImportRows({
    rows: plan.rows, targetIds, tableId, readCell, lackingIn, columnById: new Map([...allLeafColumns, ...madeColumns].map((column) => [column.id, column])),
  }), [tableId, allLeafColumns, readCell, lackingIn]);

  const check = useCallback((plan: ImportPlan): ImportCheck => {
    if (plan.kind === 'outline') {
      const missing = [...new Set(lackingIn(plan.clipboard).flat().map((column) => column.label))];
      const whyNot = missing.length === 0 ? null
        : `Nodes here must have ${listed(missing, 'and')}, and an outline holds only names. Import a spreadsheet (CSV, TSV) that has ${missing.length === 1 ? 'it' : 'them'}.`;
      return { count: plan.clipboard.nodes.length, leftOut: [], whyNot };
    }
    // What goes into new columns is asked nothing: no node had to have it before.
    const { clipboard, leftOut } = read(plan, plan.targets.map((target) => (target.kind === 'column' ? target.columnId : null)), []);
    const count = clipboard?.nodes.length ?? 0;
    return { count, leftOut, whyNot: count > 0 || leftOut.length === 0 ? null : `None of the rows can be added: ${whyLeftOut(leftOut)}.` };
  }, [lackingIn, read]);

  const run = useCallback((plan: ImportPlan) => {
    const startedAt = performance.now();
    const where = zoomRowId ?? null;
    if (plan.kind === 'outline') {
      importNodes(plan.clipboard, where, `Import ${plural(plan.clipboard.nodes.length, 'node')} from "${plan.fileName}"`);
      logger.info({ tableId, nodes: plan.clipboard.nodes.length, ms: Math.round(performance.now() - startedAt) }, 'import: outline');
      return;
    }
    let lastColumnId = allLeafColumns.at(-1)?.id ?? null;
    const madeColumns: Column[] = [];
    const targetIds = plan.targets.map((target, index) => {
      if (target.kind === 'skip') return null;
      if (target.kind === 'column') return target.columnId;
      const column = createColumn(plan.headers[index]?.trim() || `Column ${index + 1}`, plan.numberColumns[index] ?? false, lastColumnId);
      madeColumns.push(column);
      lastColumnId = column.id;
      return column.id;
    });
    const { clipboard, leftOut, unread } = read(plan, targetIds, madeColumns);
    if (!clipboard) return;
    importNodes(clipboard, where, `Import ${plural(clipboard.nodes.length, 'row')} from "${plan.fileName}"`);
    if (unread.length > 0) {
      toast.warning(`${plural(unread.length, 'value')} could not be read and stayed empty: ${examplesOf(unread)}`, { id: 'import-unread', duration: 15_000 });
    }
    if (leftOut.length > 0) {
      toast.warning(`${plural(leftOut.length, 'row')} not added: ${whyLeftOut(leftOut)}.`, {
        id: 'import-left-out', duration: 60_000, action: { label: 'Copy them', onClick: () => copyRows([plan.headers, ...leftOut.map((row) => row.cells)]) },
      });
    }
    logger.info({
      tableId, rows: clipboard.nodes.length, leftOut: leftOut.length, newColumns: madeColumns.length, unread: unread.length, ms: Math.round(performance.now() - startedAt),
    }, 'import: rows');
  }, [tableId, allLeafColumns, zoomRowId, createColumn, importNodes, read]);

  return { run, check };
}
