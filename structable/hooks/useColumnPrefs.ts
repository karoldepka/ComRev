import { useCallback, useEffect, useState } from 'react';
import { localStore } from '../services/localStore';

export function useColumnPrefs(tableId: string) {
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(
    () => localStore.getColumnWidths(tableId),
  );
  const [columnOrder, setColumnOrder] = useState<string[]>(
    () => localStore.getColumnOrder(tableId),
  );

  useEffect(() => {
    if (Object.keys(columnWidths).length > 0) localStore.setColumnWidths(tableId, columnWidths);
  }, [tableId, columnWidths]);

  /** Puts columns `movedIds` (a group: all in it) before column `toId`. */
  const reorderColumns = useCallback((movedIds: string[], toId: string, allLeafIds: string[]) => {
    const next = allLeafIds.filter((id) => !movedIds.includes(id));
    const toIdx = next.indexOf(toId);
    if (toIdx === -1) return;
    next.splice(toIdx, 0, ...movedIds);
    setColumnOrder(next);
    localStore.setColumnOrder(tableId, next);
  }, [tableId]);

  const moveColumnsToLeftEdge = useCallback((colIds: string[], allLeafIds: string[]) => {
    const colIdSet = new Set(colIds);
    const moving = allLeafIds.filter((id) => colIdSet.has(id));
    const rest = allLeafIds.filter((id) => !colIdSet.has(id));
    const next = [...moving, ...rest];
    setColumnOrder(next);
    localStore.setColumnOrder(tableId, next);
  }, [tableId]);

  /** Puts back an earlier order (undo of a reorder). */
  const restoreColumnOrder = useCallback((order: string[]) => {
    setColumnOrder(order);
    localStore.setColumnOrder(tableId, order);
  }, [tableId]);

  const insertColumnAfter = useCallback((newColId: string, afterColId: string | null) => {
    setColumnOrder((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      const idx = afterColId ? prev.indexOf(afterColId) : -1;
      next.splice(idx >= 0 ? idx + 1 : next.length, 0, newColId);
      localStore.setColumnOrder(tableId, next);
      return next;
    });
  }, [tableId]);

  return {
    columnWidths, setColumnWidths,
    columnOrder, setColumnOrder,
    reorderColumns,
    moveColumnsToLeftEdge,
    restoreColumnOrder,
    insertColumnAfter,
  };
}
