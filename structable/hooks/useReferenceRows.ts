import { useCallback, useEffect, useMemo, useState } from 'react';
import { ALL_ROWS, fetchTablePage } from '../services/pagedRows';
import { MANUAL_ORDER_SORT } from '../services/rowOrder';
import type { SyncClient } from '../services/syncClient';
import { whenSeen } from '../services/whenSeen';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';

const RETRY_MS = 5000;
/** All a reference cell or its picker shows of a node: its name and classes (icons, allowed classes); a quick read. */
const REFERENCE_FIELDS = 'full_name,classes';

/**
 * Rows of every table referenced by a reference column, in manual order (the picker order).
 * Retries failed loads; keeps the last good rows meanwhile. `addRow` shows a row just made here at once,
 * `dropRows` takes away ones that were deleted here.
 * `settledTables`: the tables that have answered — read, or refused (not shared with this reader, and no copy
 * here) — so a link to a node that is not among their rows is known to be private, not merely not loaded yet.
 */
export function useReferenceRows(api: SyncClient | null, refTableIds: string[]): { rowsByTable: Map<string, DataRow[]>; settledTables: ReadonlySet<string>; addRow: (tableId: string, row: DataRow) => void; dropRows: (tableId: string, rowIds: readonly string[]) => void } {
  const [rowsByTable, setRowsByTable] = useState<Map<string, DataRow[]>>(new Map());
  const [settledTables, setSettledTables] = useState<ReadonlySet<string>>(new Set());
  const settle = useCallback((tableId: string) => {
    setSettledTables((prev) => (prev.has(tableId) ? prev : new Set(prev).add(tableId)));
  }, []);
  const key = useMemo(() => [...new Set(refTableIds)].sort().join('|'), [refTableIds]);

  useEffect(() => {
    if (!api || !key) return;
    let active = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const load = (tableId: string) => {
      const params = new URLSearchParams({ sort: `${MANUAL_ORDER_SORT.col}:${MANUAL_ORDER_SORT.dir}`, select: REFERENCE_FIELDS });
      fetchTablePage((chunkParams) => api.fetchDataRows(tableId, chunkParams), (chunkParams) => api.peekDataRows(tableId, chunkParams), params, 1, ALL_ROWS)
        .then((payload) => {
          if (!active) return;
          setRowsByTable((prev) => new Map(prev).set(tableId, payload.data));
          settle(tableId);
        })
        .catch((err: unknown) => {
          logger.error({ err, tableId }, 'reference rows: load failed, retrying');
          if (!active) return;
          settle(tableId);
          timers.push(setTimeout(() => load(tableId), RETRY_MS));
        });
    };
    const loadAll = () => key.split('|').forEach(load);
    loadAll();
    const readAgain = api.readAgain$.pipe(whenSeen()).subscribe(loadAll);
    return () => {
      active = false;
      readAgain.unsubscribe();
      timers.forEach(clearTimeout);
    };
  }, [api, key, settle]);

  const addRow = useCallback((tableId: string, row: DataRow) => {
    setRowsByTable((prev) => new Map(prev).set(tableId, [...(prev.get(tableId) ?? []), row]));
  }, []);

  const dropRows = useCallback((tableId: string, rowIds: readonly string[]) => {
    setRowsByTable((prev) => new Map(prev).set(tableId, (prev.get(tableId) ?? []).filter((row) => !rowIds.includes(String(row['id'] ?? '')))));
  }, []);

  return { rowsByTable, settledTables, addRow, dropRows };
}
