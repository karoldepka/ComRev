import { useCallback } from 'react';
import type { ColumnDataType } from '../AddColumnDialog';
import type { ApiCustomColumn } from '../../types/table';
import { newId } from '../../utils/ids';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';
import type { Column } from './columns';
import { columnCreateBody, newColumnFromPayload } from './newColumn';

export type ColumnMakerOptions = {
  api: { createCustomColumn: (ownerId: string, body: ReturnType<typeof columnCreateBody> & { view_id: string }, id: string) => Promise<unknown> } | null;
  tableId: string;
  /** Where new columns belong (a class: an attribute; or the view). */
  ownerId: string;
  setCustomColumns: (update: (previous: ApiCustomColumn[]) => ApiCustomColumn[]) => void;
  insertColumnAfter: (id: string, afterId: string | null) => void;
};

/** A plain new column (text, number, yes/no, date…) after `afterId`, shown at once, then queued; `what` names who asked. */
export type MakeColumn = (title: string, columnType: ColumnDataType, afterId: string | null, description: string | null, what: string) => Column;

/** Makes columns the way the Add column dialog would, without it: for an import's new columns and the AI fill's. */
export function useMakeColumn({ api, tableId, ownerId, setCustomColumns, insertColumnAfter }: ColumnMakerOptions): MakeColumn {
  return useCallback((title, columnType, afterId, description, what) => {
    const id = newId();
    const column = newColumnFromPayload(id, afterId, {
      title, columnType, customId: id, description, expression: null, refTableId: null,
      refClassIds: [], matrixValueType: 'boolean', groupColumnIds: [], parentGroupId: null, ratingMax: 5, ownerId,
    });
    setCustomColumns((previous) => [...previous, column]);
    insertColumnAfter(id, afterId);
    api?.createCustomColumn(ownerId, { ...columnCreateBody(column), view_id: tableId }, id).catch((error: unknown) => {
      logger.error({ error: String(error), columnId: id }, `${what}: could not create a column`);
      showProblem(`Could not create column "${title}"`, error);
    });
    return { id, label: title, types: column.types };
  }, [api, tableId, ownerId, setCustomColumns, insertColumnAfter]);
}
