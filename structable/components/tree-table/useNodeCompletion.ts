'use client';

import type { Dispatch, SetStateAction } from 'react';
import { toast } from 'sonner';
import type { SyncClient } from '../../services/syncClient';
import type { UndoHistory } from '../../services/undoHistory';
import type { ApiCustomColumn, DataRow } from '../../types/table';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';

/** When a node was marked complete (ISO timestamp); empty / null = not complete. */
export const WHEN_DONE_FIELD = 'when_done';

export const isDone = (row: DataRow | undefined): boolean => {
  const value = row?.[WHEN_DONE_FIELD];
  return typeof value === 'string' && value !== '';
};

/** Which nodes the tree shows. */
export type DoneFilter = 'all' | 'notdone' | 'done';

export const DONE_FILTER_OPTIONS: { value: DoneFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'notdone', label: 'Not done' },
  { value: 'done', label: 'Done' },
];

/**
 * Whether a node is shown under `filter`. 'notdone' hides completed nodes (their subtrees go with them);
 * 'done' shows completed nodes plus the ancestors leading to them, so they keep their place in the tree.
 * Null = everything is shown.
 */
export function doneFilterPredicate(
  filter: DoneFilter,
  rowById: Map<string, DataRow>,
  childIdsByParent: Map<string, string[]>,
): ((rowId: string) => boolean) | null {
  if (filter === 'all') return null;
  if (filter === 'notdone') return (rowId) => !isDone(rowById.get(rowId));
  const leadsToDone = new Map<string, boolean>();
  const visit = (rowId: string, branch: Set<string>): boolean => {
    const known = leadsToDone.get(rowId);
    if (known !== undefined) return known;
    if (branch.has(rowId)) return false; // cycle
    branch.add(rowId);
    let result = isDone(rowById.get(rowId));
    for (const childId of childIdsByParent.get(rowId) ?? []) {
      if (visit(childId, branch)) result = true;
    }
    branch.delete(rowId);
    leadsToDone.set(rowId, result);
    return result;
  };
  return (rowId) => visit(rowId, new Set());
}

type Deps = {
  api: SyncClient | null;
  tableId: string;
  rows: DataRow[];
  setRows: Dispatch<SetStateAction<DataRow[]>>;
  customColumns: ApiCustomColumn[];
  setCustomColumns: Dispatch<SetStateAction<ApiCustomColumn[]>>;
  recordChange: (description: string) => void;
  onWriteError: (rowId: string, err: unknown) => void;
  undoHistory: UndoHistory;
};

/** Mark nodes complete / not complete; the time they were completed is stored in `when_done`. */
export function useNodeCompletion({ api, tableId, rows, setRows, customColumns, setCustomColumns, recordChange, onWriteError, undoHistory }: Deps) {
  const rowById = (rowId: string) => rows.find((row) => String(row['id'] ?? '') === rowId);

  /** The "Done" column (a timestamp), created on the table the first time a node there is completed. */
  const ensureDoneColumn = () => {
    if (!api || customColumns.some((column) => column.id === WHEN_DONE_FIELD)) return;
    const column: ApiCustomColumn = {
      id: WHEN_DONE_FIELD,
      title: 'Done',
      description: 'When the node was marked complete',
      expression: null,
      position_before: null,
      position_after: null,
      read_only: false,
      readOnly: false,
      is_frozen: false,
      types: ['timestamptz'],
      data_types: ['text'],
      ref_table_id: null,
    };
    setCustomColumns((prev) => [...prev, column]);
    api.createCustomColumn(tableId, {
      title: column.title,
      description: column.description,
      types: column.types,
      data_types: column.data_types,
    }, WHEN_DONE_FIELD).catch((err: unknown) => {
      logger.error({ err, tableId }, 'could not create the Done column');
      showProblem('Could not create the Done column', err);
    });
  };

  /** Complete the nodes, or un-complete them when all of them are complete already. */
  const toggleDone = (rowIds: string[]) => {
    const ids = [...new Set(rowIds)].filter(Boolean);
    if (!api || ids.length === 0) return;
    const markDone = !ids.every((rowId) => isDone(rowById(rowId)));
    const value = markDone ? new Date().toISOString() : null;
    if (markDone) ensureDoneColumn();
    const what = ids.length === 1 ? 'node' : `${ids.length} nodes`;
    const label = markDone ? `Mark ${what} complete` : `Mark ${what} not complete`;
    const before = new Map(ids.map((rowId) => [rowId, rowById(rowId)?.[WHEN_DONE_FIELD] ?? null]));
    const after = new Map(ids.map((rowId) => [rowId, value]));
    setDone(after, label);
    undoHistory.push({ label, undo: () => setDone(before, `Undo: ${label}`), redo: () => setDone(after, label) });
  };

  /** Store when each node was completed (null: not complete). */
  const setDone = (values: Map<string, unknown>, description: string) => {
    if (!api) return;
    setRows((prev) => prev.map((row) => {
      const rowId = String(row['id'] ?? '');
      return values.has(rowId) ? { ...row, [WHEN_DONE_FIELD]: values.get(rowId) } : row;
    }));
    recordChange(description);
    for (const [rowId, value] of values) {
      api.upsertCellValue(rowId, WHEN_DONE_FIELD, value, tableId).catch((err: unknown) => onWriteError(rowId, err));
    }
  };

  /** Menu label for toggling these nodes. */
  const doneLabel = (rowIds: string[]) => {
    const allDone = rowIds.length > 0 && rowIds.every((rowId) => isDone(rowById(rowId)));
    const what = rowIds.length > 1 ? ` (${rowIds.length} nodes)` : '';
    return `${allDone ? 'Mark not complete' : 'Mark complete'}${what}`;
  };

  return { toggleDone, doneLabel };
}
