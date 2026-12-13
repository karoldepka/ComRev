'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { SyncClient } from '../../services/syncClient';
import type { DataRow } from '../../types/table';
import { ancestorPaths, wholeTableRows, wholeTableRowsNow } from '../../services/rowTree';

const NO_PATHS = new Map<string, DataRow[]>();

/**
 * Where each of `rowIds` sits in the whole table (its ancestors, top-down), for nodes shown without their parents:
 * search and filter matches, a child whose parent is on another page. From this tab's copy of the table at once,
 * else this device's or the server's (read once per table). Empty while `enabled` is false.
 */
export function useAncestorPaths(
  api: SyncClient | null,
  tableId: string,
  rows: DataRow[],
  rowIds: string[],
  enabled: boolean,
): Map<string, DataRow[]> {
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [loaded, setLoaded] = useState<{ tableId: string; rows: DataRow[] } | null>(null);
  const now = useMemo(() => (enabled && api ? wholeTableRowsNow(api, tableId, rows) : undefined), [api, tableId, rows, enabled]);
  const loadedHere = loaded?.tableId === tableId ? loaded.rows : undefined;

  useEffect(() => {
    if (!enabled || !api || now || loadedHere) return;
    let cancelled = false;
    void wholeTableRows(api, tableId, () => rowsRef.current, 'ancestor paths').then((all) => {
      if (!cancelled) setLoaded({ tableId, rows: all });
    });
    return () => { cancelled = true; };
  }, [api, tableId, enabled, now, loadedHere]);

  const idsKey = rowIds.join(' ');
  return useMemo(() => {
    const all = now ?? loadedHere;
    return enabled && all ? ancestorPaths(all, idsKey ? idsKey.split(' ') : []) : NO_PATHS;
  }, [enabled, now, loadedHere, idsKey]);
}
