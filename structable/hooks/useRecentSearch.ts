import { useEffect, useMemo, useState } from 'react';
import { RECENT_NODES, recentNodes, recentResults, type RecentSource } from '../components/tree-table/recentNodes';
import type { GlobalSearchResult } from '../components/tree-table/search';
import { touchable, WHEN_LAST_TOUCHED } from '../services/lastTouched';
import type { SyncClient } from '../services/syncClient';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';
import { problemOf } from '../utils/problems';

type TableName = { id: string; title: string };
type ServerRead = { sources: RecentSource[]; loading: boolean; error: string | null };

export type RecentSearch = {
  /** The recently used nodes, as the search lists them. */
  results: GlobalSearchResult[];
  loading: boolean;
  /** Tables that could not be read (their nodes loaded here are still listed). */
  error: string | null;
};

type Params = {
  api: SyncClient | null;
  enabled: boolean;
  /** Of every table, not only this one. Always so where this one has no nodes of its own (the tables, the columns). */
  everyTable: boolean;
  tableId: string;
  tableTitle: string;
  tables: readonly TableName[];
  /** The rows loaded here. */
  rows: readonly DataRow[];
  /** The node the user is in: not listed. */
  openNodeId: string | null;
};

const NOTHING: ServerRead = { sources: [], loading: false, error: null };

/** The nodes of a table touched last, newest first; one more than shown, as the open one is left out. */
const newestFirst = () => new URLSearchParams({
  page: '1', per_page: String(RECENT_NODES + 1), sort: `${WHEN_LAST_TOUCHED}:desc`,
});

async function readRecent(api: SyncClient, tables: readonly TableName[]): Promise<ServerRead> {
  const reads = await Promise.allSettled(tables.map(({ id }) => api.fetchDataRows(id, newestFirst())));
  const problems: string[] = [];
  const sources = reads.map((read, index): RecentSource => {
    const { id, title } = tables[index];
    if (read.status === 'fulfilled') return { tableId: id, tableTitle: title || id, rows: read.value.data };
    const { reason } = problemOf(read.reason);
    logger.warn({ tableId: id, error: reason }, 'recently used: could not read a table');
    problems.push(`${title || id}: ${reason}`);
    return { tableId: id, tableTitle: title || id, rows: [] };
  });
  return { sources, loading: false, error: problems.length > 0 ? problems.join('; ') : null };
}

/** What the server has (this device's copy when offline), read again each time it is `enabled`. */
function useServerRecent(api: SyncClient | null, enabled: boolean, tables: readonly TableName[]): ServerRead {
  const [state, setState] = useState<ServerRead>(NOTHING);
  // By what the tables are called, not by the list: it is made anew when any setting of a table changes.
  const tableKey = JSON.stringify(tables.filter(({ id }) => touchable(id, id)).map(({ id, title }) => ({ id, title })));

  useEffect(() => {
    const readTables = JSON.parse(tableKey) as TableName[];
    if (!api || !enabled || readTables.length === 0) {
      setState(NOTHING);
      return;
    }
    let active = true;
    setState({ sources: [], loading: true, error: null });
    void readRecent(api, readTables).then((read) => { if (active) setState(read); });
    return () => { active = false; };
  }, [api, enabled, tableKey]);

  return state;
}

/** The recently used nodes, which the search lists before anything is typed (components/tree-table/recentNodes.ts). */
export function useRecentSearch({ api, enabled, everyTable, tableId, tableTitle, tables, rows, openNodeId }: Params): RecentSearch {
  const hasNodes = touchable(tableId, tableId);
  const ofEveryTable = everyTable || !hasNodes;
  const { sources, loading, error } = useServerRecent(api, enabled, ofEveryTable ? tables : [{ id: tableId, title: tableTitle }]);
  const results = useMemo(() => {
    if (!enabled) return [];
    // What is loaded here first: it shows at once, and has the changes not on the server yet.
    const loaded = hasNodes ? [{ tableId, tableTitle, rows }] : [];
    return recentResults(recentNodes([...loaded, ...sources], openNodeId), ofEveryTable);
  }, [enabled, hasNodes, ofEveryTable, openNodeId, rows, sources, tableId, tableTitle]);
  return { results, loading, error };
}
