'use client';

import type { Dispatch, SetStateAction } from 'react';
import { toast } from 'sonner';
import type { SyncClient } from '../../services/syncClient';
import type { ApiCustomColumn, DataRow } from '../../types/table';
import logger from '../../utils/logger';
import { errMsg } from './dom';

/** When a node was marked complete (ISO timestamp); empty / null = not complete. */
export const WHEN_DONE_FIELD = 'when_done';

export const isDone = (row: DataRow | undefined): boolean => {
  const value = row?.[WHEN_DONE_FIELD];
  return typeof value === 'string' && value !== '';
};

type Deps = {
  api: SyncClient | null;
  tableId: string;
  rows: DataRow[];
  setRows: Dispatch<SetStateAction<DataRow[]>>;
  customColumns: ApiCustomColumn[];
  setCustomColumns: Dispatch<SetStateAction<ApiCustomColumn[]>>;
  recordChange: (description: string) => void;
  onWriteError: (rowId: string, err: unknown) => void;
};

/** Mark nodes complete / not complete; the time they were completed is stored in `when_done`. */
export function useNodeCompletion({ api, tableId, rows, setRows, customColumns, setCustomColumns, recordChange, onWriteError }: Deps) {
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
      toast.error(`Could not create the Done column: ${errMsg(err)}`);
    });
  };

  /** Complete the nodes, or un-complete them when all of them are complete already. */
  const toggleDone = (rowIds: string[]) => {
    const ids = [...new Set(rowIds)].filter(Boolean);
    if (!api || ids.length === 0) return;
    const markDone = !ids.every((rowId) => isDone(rowById(rowId)));
    const value = markDone ? new Date().toISOString() : null;
    if (markDone) ensureDoneColumn();
    const idSet = new Set(ids);
    setRows((prev) => prev.map((row) => (idSet.has(String(row['id'] ?? '')) ? { ...row, [WHEN_DONE_FIELD]: value } : row)));
    const what = ids.length === 1 ? 'node' : `${ids.length} nodes`;
    recordChange(markDone ? `Mark ${what} complete` : `Mark ${what} not complete`);
    for (const rowId of ids) {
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
