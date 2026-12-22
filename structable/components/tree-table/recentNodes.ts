/**
 * "Recently used": the nodes opened or edited last, the latest first. The search shows them before anything is typed.
 * The signed-in user's own (services/recentlyUsed.ts); signed out there is no telling whose is whose, so by the nodes'
 * When Last Touched (services/lastTouched.ts). Pure; hooks/useRecentSearch.ts reads what they are made from.
 */
import { WHEN_LAST_TOUCHED } from '../../services/lastTouched';
import type { FindNode } from '../../services/nodeMentions';
import { nodeScope } from '../../services/nodeScope';
import type { UsedNode } from '../../services/recentlyUsed';
import type { DataRow } from '../../types/table';
import { timeAgo } from '../../utils/timeAgo';
import { FULL_NAME_COL_ID, rowClassIds } from './columns';
import { rowTitle, type GlobalSearchResult } from './search';

/** How many are shown. */
export const RECENT_NODES = 10;

/** Nodes of one table (loaded here, or read from the server). */
export type RecentSource = { tableId: string; tableTitle: string; rows: readonly DataRow[] };

export type RecentNode = { rowId: string; tableId: string; tableTitle: string; title: string; classIds: string[]; usedAt: number };

const touchedAtOf = (row: DataRow): number => Date.parse(String(row[WHEN_LAST_TOUCHED] ?? ''));

/**
 * The nodes of `sources` touched last, by anyone, each once: with its latest copy, in the first source that has it (a
 * node can be in several tables, all of them views of one store). Without `openNodeId`: the user is there already.
 */
export function lastTouchedNodes(sources: readonly RecentSource[], openNodeId: string | null, limit = RECENT_NODES): RecentNode[] {
  const latest = new Map<string, { source: RecentSource; row: DataRow; usedAt: number }>();
  for (const source of sources) {
    for (const row of source.rows) {
      const rowId = String(row['id'] ?? '');
      const usedAt = touchedAtOf(row);
      if (!rowId || rowId === openNodeId || Number.isNaN(usedAt)) continue;
      const known = latest.get(rowId);
      if (!known) latest.set(rowId, { source, row, usedAt });
      else if (usedAt > known.usedAt) latest.set(rowId, { ...known, row, usedAt });
    }
  }
  return [...latest].sort(([, a], [, b]) => b.usedAt - a.usedAt).slice(0, limit).map(([rowId, { source, row, usedAt }]) => (
    { rowId, tableId: source.tableId, tableTitle: source.tableTitle, title: rowTitle(row), classIds: rowClassIds(row), usedAt }
  ));
}

type OwnUses = {
  /** The latest first, each node once. */
  uses: readonly UsedNode[];
  /** A node loaded here: its name now, before what was known of it when it was used. */
  findNode: FindNode;
  titleOfTable: (tableId: string) => string;
  openNodeId: string | null;
};

/** The nodes the user used last. One whose name is not known here (yet) is left out: there is nothing to tell it by. */
export function ownRecentNodes({ uses, findNode, titleOfTable, openNodeId }: OwnUses, limit = RECENT_NODES): RecentNode[] {
  return uses.flatMap(({ row_id, table_id, when, full_name, classes }): RecentNode[] => {
    // A column or a table is used too, but is no node to go to.
    if (row_id === openNodeId || nodeScope(table_id) !== 'nodes') return [];
    const node = findNode(row_id) ?? (full_name === undefined ? undefined : { full_name, classes: classes ?? [] });
    if (!node) return [];
    const title = rowTitle({ [FULL_NAME_COL_ID]: node.full_name });
    return [{ rowId: row_id, tableId: table_id, tableTitle: titleOfTable(table_id), title, classIds: node.classes, usedAt: Date.parse(when) }];
  }).slice(0, limit);
}

/** The recently used nodes as the search lists them: name, class icons, when; `nameTables`: their table too. */
export function recentResults(nodes: readonly RecentNode[], nameTables: boolean, now: number = Date.now()): GlobalSearchResult[] {
  return nodes.map(({ usedAt, ...node }) => ({
    ...node,
    id: `recent:${node.rowId}`,
    kind: 'recent-row' as const,
    columnId: null,
    detail: [nameTables ? node.tableTitle : '', timeAgo(usedAt, now)].filter(Boolean).join(' · '),
  }));
}
