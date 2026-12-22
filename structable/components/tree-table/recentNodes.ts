/**
 * "Recently used": the nodes opened or edited last (their When Last Touched, services/lastTouched.ts), newest first.
 * The search shows them before anything is typed. Pure; hooks/useRecentNodes.ts reads them from the server.
 */
import { WHEN_LAST_TOUCHED } from '../../services/lastTouched';
import type { DataRow } from '../../types/table';
import { timeAgo } from '../../utils/timeAgo';
import { rowClassIds } from './columns';
import { rowTitle, type GlobalSearchResult } from './search';

/** How many are shown. */
export const RECENT_NODES = 10;

/** Nodes of one table (loaded here, or read from the server). */
export type RecentSource = { tableId: string; tableTitle: string; rows: readonly DataRow[] };

type RecentNode = { rowId: string; tableId: string; tableTitle: string; row: DataRow; touchedAt: number };

const touchedAtOf = (row: DataRow): number => Date.parse(String(row[WHEN_LAST_TOUCHED] ?? ''));

/**
 * The nodes of `sources` touched last, each once: with its latest copy, in the first source that has it (a node can be
 * in several tables, all of them views of one store). Without `openNodeId`: the user is there already.
 */
export function recentNodes(sources: readonly RecentSource[], openNodeId: string | null, limit = RECENT_NODES): RecentNode[] {
  const latest = new Map<string, RecentNode>();
  for (const { tableId, tableTitle, rows } of sources) {
    for (const row of rows) {
      const rowId = String(row['id'] ?? '');
      const touchedAt = touchedAtOf(row);
      if (!rowId || rowId === openNodeId || Number.isNaN(touchedAt)) continue;
      const known = latest.get(rowId);
      if (!known) latest.set(rowId, { rowId, tableId, tableTitle, row, touchedAt });
      else if (touchedAt > known.touchedAt) latest.set(rowId, { ...known, row, touchedAt });
    }
  }
  return [...latest.values()].sort((a, b) => b.touchedAt - a.touchedAt).slice(0, limit);
}

/** The recently used nodes as the search lists them: name, class icons, when; `nameTables`: their table too. */
export function recentResults(nodes: readonly RecentNode[], nameTables: boolean, now: number = Date.now()): GlobalSearchResult[] {
  return nodes.map(({ rowId, tableId, tableTitle, row, touchedAt }) => ({
    id: `recent:${rowId}`,
    kind: 'recent-row' as const,
    tableId,
    tableTitle,
    rowId,
    classIds: rowClassIds(row),
    columnId: null,
    title: rowTitle(row),
    detail: nameTables ? `${tableTitle} · ${timeAgo(touchedAt, now)}` : timeAgo(touchedAt, now),
  }));
}
