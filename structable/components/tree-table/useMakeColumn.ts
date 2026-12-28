import { useCallback, useRef } from 'react';
import type { ColumnDataType } from '../AddColumnDialog';
import type { ApiCustomColumn } from '../../types/table';
import { newId } from '../../utils/ids';
import type { Column } from './columns';
import { newColumnFromPayload } from './newColumn';

type Options = {
  /** Shows and queues a new column after another (useColumnEdits). */
  add: (column: ApiCustomColumn, afterId: string | null) => void;
  /** Where new columns belong (a class: an attribute; or the view). */
  ownerId: string;
};

/** A plain new column (text, number, yes/no, date…) after `afterId`, shown at once, then queued. */
export type MakeColumn = (title: string, columnType: ColumnDataType, afterId: string | null, description: string | null) => Column;

/** Makes columns the way the Add column dialog would, without it: for an import's new columns and the AI fill's. */
export function useMakeColumn(options: Options): MakeColumn {
  const latest = useRef(options);
  latest.current = options;
  return useCallback((title, columnType, afterId, description) => {
    const id = newId();
    const column = newColumnFromPayload(id, afterId, {
      title, columnType, customId: id, description, expression: null, refTableId: null,
      refClassIds: [], matrixValueType: 'boolean', groupColumnIds: [], parentGroupId: null, ratingMax: 5, ownerId: latest.current.ownerId,
    });
    latest.current.add(column, afterId);
    return { id, label: title, types: column.types };
  }, []);
}
