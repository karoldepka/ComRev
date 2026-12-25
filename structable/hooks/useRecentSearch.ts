import { useEffect, useMemo, useState } from 'react';
import {
  lastTouchedNodes, ownRecentNodes, RECENT_NODES, recentResults, type RecentSource,
} from '../components/tree-table/recentNodes';
import type { GlobalSearchResult } from '../components/tree-table/search';
import { touchable, WHEN_LAST_TOUCHED } from '../services/lastTouched';
import type { FindNode } from '../services/nodeMentions';
import { fetchRecentlyUsed, mergedUses, namesOf, type UsedNode } from '../services/recentlyUsed';
import type { SyncClient } from '../services/syncClient';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';
import { problemOf } from '../utils/problems';
import { useHistoryReader } from './useHistory';

type TableName = { id: string; title: string };

export type RecentSearch = {
  /** The recently used nodes, as the search lists them. */
  results: GlobalSearchResult[];
  loading: boolean;
  /** Why some may be missing (what this device knows is still listed). */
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
  findNode: FindNode;
};

/** Read one more than shown: the open one is left out. */
const NODES_READ = RECENT_NODES + 1;

type OwnUses = { uses: UsedNode[]; loading: boolean; error: string | null };
const NO_USES: OwnUses = { uses: [], loading: false, error: null };

/** This device's list; none (logged) when its storage does not answer. */
const readHere = (api: SyncClient, tableId: string | undefined): Promise<UsedNode[]> => (
  api.recentlyUsedHere(tableId, NODES_READ).catch((error: unknown) => {
    logger.error({ error: String(error) }, 'recently used: could not read this device’s');
    return [];
  })
);

type Answer = { fromServer: UsedNode[] | null; error: string | null };

const askServer = (tableId: string | undefined): Promise<Answer> => fetchRecentlyUsed(tableId, NODES_READ).then(
  (fromServer) => ({ fromServer, error: null }),
  (error: unknown) => {
    const { reason } = problemOf(error);
    logger.warn({ error: reason }, 'recently used: the server did not tell');
    return { fromServer: null, error: reason };
  },
);

/** The names the server told, for the next time (also offline). */
const keepNames = (api: SyncClient, uses: UsedNode[]): Promise<void> => (
  api.keepHistory({ entries: [], nodes: namesOf(uses), next_before: null }).catch((error: unknown) => {
    logger.warn({ error: String(error) }, 'recently used: could not keep the names on this device');
  })
);

/** What `readerId` used last in `tableId` (none: anywhere): at once what this device knows, then the server's list. */
function useOwnUses(api: SyncClient | null, readerId: string | undefined, tableId: string | undefined): OwnUses {
  const [state, setState] = useState<OwnUses>(NO_USES);

  useEffect(() => {
    if (!api || !readerId) {
      setState(NO_USES);
      return;
    }
    let active = true;
    const show = (next: OwnUses) => { if (active) setState(next); };
    show({ uses: [], loading: true, error: null });
    const answer = askServer(tableId);
    void readHere(api, tableId).then(async (here) => {
      show({ uses: here, loading: true, error: null });
      const { fromServer, error } = await answer;
      show({ uses: mergedUses(here, fromServer), loading: false, error });
      if (fromServer) await keepNames(api, fromServer);
    });
    return () => { active = false; };
  }, [api, readerId, tableId]);

  return state;
}

type TouchedRead = { sources: RecentSource[]; loading: boolean; error: string | null };
const NOTHING: TouchedRead = { sources: [], loading: false, error: null };

/** The nodes of a table touched last (by anyone), newest first. */
const newestFirst = () => new URLSearchParams({ page: '1', per_page: String(NODES_READ), sort: `${WHEN_LAST_TOUCHED}:desc` });

async function readTouched(api: SyncClient, tables: readonly TableName[]): Promise<TouchedRead> {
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

/** The nodes of `tables` touched last, from the server (this device's copy when offline), read each time it is `enabled`. */
function useLastTouched(api: SyncClient | null, enabled: boolean, tables: readonly TableName[]): TouchedRead {
  const [state, setState] = useState<TouchedRead>(NOTHING);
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
    void readTouched(api, readTables).then((read) => { if (active) setState(read); });
    return () => { active = false; };
  }, [api, enabled, tableKey]);

  return state;
}

/**
 * The recently used nodes, which the search lists before anything is typed: the signed-in user's own, else (signed out:
 * no telling who is who) those touched last by anyone (components/tree-table/recentNodes.ts).
 */
export function useRecentSearch({ api, enabled, everyTable, tableId, tableTitle, tables, rows, openNodeId, findNode }: Params): RecentSearch {
  const readerId = useHistoryReader()?.id;
  const hasNodes = touchable(tableId, tableId);
  const ofEveryTable = everyTable || !hasNodes;
  const own = useOwnUses(api, enabled ? readerId : undefined, ofEveryTable ? undefined : tableId);
  const touched = useLastTouched(api, enabled && !readerId, ofEveryTable ? tables : [{ id: tableId, title: tableTitle }]);

  const results = useMemo(() => {
    if (!enabled) return [];
    if (readerId) {
      const titleOfTable = (id: string) => tables.find((table) => table.id === id)?.title ?? '';
      return recentResults(ownRecentNodes({ uses: own.uses, findNode, titleOfTable, openNodeId }), ofEveryTable);
    }
    // What is loaded here first: it shows at once, and has the changes not on the server yet.
    const loaded = hasNodes ? [{ tableId, tableTitle, rows }] : [];
    return recentResults(lastTouchedNodes([...loaded, ...touched.sources], openNodeId), ofEveryTable);
  }, [enabled, findNode, hasNodes, ofEveryTable, openNodeId, own.uses, readerId, rows, tableId, tableTitle, tables, touched.sources]);

  const { loading, error } = readerId ? own : touched;
  return { results, loading, error };
}
