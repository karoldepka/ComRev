import { useCallback } from 'react';
import { toast } from 'sonner';
import type { ApiCustomColumn } from '../../types/table';
import type { NodeClipboard } from '../../services/appClipboard';
import { rowsClipboard, type ImportTarget } from '../../services/importFile';
import { newId } from '../../utils/ids';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';
import { parseCellText } from './cellText';
import { CLASSES_COL_ID, isFileColumn, isReferenceColumn, type Column } from './columns';
import { columnCreateBody, newColumnFromPayload } from './newColumn';

/** What the import dialog asks for: spreadsheet rows into columns, or an outline's nodes. */
export type ImportPlan =
  | { kind: 'rows'; fileName: string; headers: string[]; rows: string[][]; targets: ImportTarget[]; numberColumns: boolean[] }
  | { kind: 'outline'; fileName: string; clipboard: NodeClipboard };

/** Columns a file column can go into: ones holding typed values (not formulas, links, files, classes or matrices). */
export function importableColumns(columns: readonly Column[]): Column[] {
  return columns.filter((column) => !column.readOnly && !column.formula && !column.matrix && column.id !== CLASSES_COL_ID
    && !isReferenceColumn(column) && !isFileColumn(column));
}

type Options = {
  api: { createCustomColumn: (ownerId: string, body: ReturnType<typeof columnCreateBody> & { view_id: string }, id: string) => Promise<unknown> } | null;
  tableId: string;
  /** Where new columns belong (a class: an attribute; or the view). */
  ownerId: string;
  allLeafColumns: readonly Column[];
  /** The node the view is zoomed into (imported nodes go inside it), or null. */
  zoomRowId: string | null;
  setCustomColumns: (update: (previous: ApiCustomColumn[]) => ApiCustomColumn[]) => void;
  insertColumnAfter: (id: string, afterId: string | null) => void;
  importNodes: (clipboard: NodeClipboard, parentId: string | null, label: string) => void;
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Runs an import: new columns first (queued before the nodes that fill them), then the nodes, one undoable step. */
export function useImportFile({ api, tableId, ownerId, allLeafColumns, zoomRowId, setCustomColumns, insertColumnAfter, importNodes }: Options) {
  /** A new column for a file column (a number column when all its cells are numbers), shown at once, then queued. */
  const createColumn = useCallback((title: string, isNumber: boolean, afterId: string | null): Column => {
    const id = newId();
    const column = newColumnFromPayload(id, afterId, {
      title, columnType: isNumber ? 'number' : 'text', customId: id, description: null, expression: null, refTableId: null,
      refClassIds: [], matrixValueType: 'boolean', groupColumnIds: [], parentGroupId: null, ratingMax: 5, ownerId,
    });
    setCustomColumns((previous) => [...previous, column]);
    insertColumnAfter(id, afterId);
    api?.createCustomColumn(ownerId, { ...columnCreateBody(column), view_id: tableId }, id).catch((error: unknown) => {
      logger.error({ error: String(error), columnId: id }, 'import: could not create a column');
      showProblem(`Could not create column "${title}"`, error);
    });
    return { id, label: title, types: column.types };
  }, [api, tableId, ownerId, setCustomColumns, insertColumnAfter]);

  return useCallback((plan: ImportPlan) => {
    const startedAt = performance.now();
    const where = zoomRowId ?? null;
    if (plan.kind === 'outline') {
      importNodes(plan.clipboard, where, `Import ${plural(plan.clipboard.nodes.length, 'node')} from "${plan.fileName}"`);
      logger.info({ tableId, nodes: plan.clipboard.nodes.length, ms: Math.round(performance.now() - startedAt) }, 'import: outline');
      return;
    }
    const columnById = new Map(allLeafColumns.map((column) => [column.id, column]));
    let lastColumnId = allLeafColumns.at(-1)?.id ?? null;
    const targetIds = plan.targets.map((target, index) => {
      if (target.kind === 'skip') return null;
      if (target.kind === 'column') return target.columnId;
      const column = createColumn(plan.headers[index]?.trim() || `Column ${index + 1}`, plan.numberColumns[index] ?? false, lastColumnId);
      columnById.set(column.id, column);
      lastColumnId = column.id;
      return column.id;
    });
    const unread: string[] = [];
    const clipboard = rowsClipboard(plan.rows, targetIds, tableId, (columnId, text) => {
      const column = columnById.get(columnId);
      if (!column) return text;
      const parsed = parseCellText(column, text);
      if (parsed.ok) return parsed.value;
      unread.push(`"${text.trim()}" in ${column.label}`);
      return undefined;
    });
    if (!clipboard) return;
    importNodes(clipboard, where, `Import ${plural(clipboard.nodes.length, 'row')} from "${plan.fileName}"`);
    if (unread.length > 0) {
      toast.warning(`${plural(unread.length, 'value')} could not be read and stayed empty: ${unread.slice(0, 3).join(', ')}${unread.length > 3 ? '…' : ''}`, { id: 'import-unread', duration: 15_000 });
    }
    logger.info({ tableId, rows: clipboard.nodes.length, newColumns: plan.targets.filter((target) => target.kind === 'new').length, unread: unread.length, ms: Math.round(performance.now() - startedAt) }, 'import: rows');
  }, [tableId, allLeafColumns, zoomRowId, createColumn, importNodes]);
}
