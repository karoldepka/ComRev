import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchTablePage } from '../services/pagedRows';
import { MANUAL_ORDER_SORT } from '../services/rowOrder';
import type { SyncClient } from '../services/syncClient';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';

/** Reference targets are lookup tables (statuses, categories, technologies); one table page of this size. */
const MAX_REFERENCE_ROWS = 1000;
const RETRY_MS = 5000;
/** All a reference cell or its picker shows of a node: its name and classes (icons, allowed classes); a quick read. */
const REFERENCE_FIELDS = 'full_name,classes';

/**
 * Rows of every table referenced by a reference column, in manual order (the picker order).
 * Retries failed loads; keeps the last good rows meanwhile. `addRow` shows a row just made here at once.
 */
export function useReferenceRows(api: SyncClient | null, refTableIds: string[]): { rowsByTable: Map<string, DataRow[]>; addRow: (tableId: string, row: DataRow) => void } {
  const [rowsByTable, setRowsByTable] = useState<Map<string, DataRow[]>>(new Map());
  const key = useMemo(() => [...new Set(refTableIds)].sort().join('|'), [refTableIds]);

  useEffect(() => {
    if (!api || !key) return;
    let active = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const load = (tableId: string) => {
      const params = new URLSearchParams({ sort: `${MANUAL_ORDER_SORT.col}:${MANUAL_ORDER_SORT.dir}`, select: REFERENCE_FIELDS });
      fetchTablePage((chunkParams) => api.fetchDataRows(tableId, chunkParams), (chunkParams) => api.peekDataRows(tableId, chunkParams), params, 1, MAX_REFERENCE_ROWS)
        .then((payload) => {
          if (active) setRowsByTable((prev) => new Map(prev).set(tableId, payload.data));
        })
        .catch((err: unknown) => {
          logger.error({ err, tableId }, 'reference rows: load failed, retrying');
          if (active) timers.push(setTimeout(() => load(tableId), RETRY_MS));
        });
    };
    key.split('|').forEach(load);
    return () => {
      active = false;
      timers.forEach(clearTimeout);
    };
  }, [api, key]);

  const addRow = useCallback((tableId: string, row: DataRow) => {
    setRowsByTable((prev) => new Map(prev).set(tableId, [...(prev.get(tableId) ?? []), row]));
  }, []);

  return { rowsByTable, addRow };
}
