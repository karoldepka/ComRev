/**
 * "Recently used" of the signed-in user: the nodes they opened or edited last, on any device, from the server's log of
 * operations (`GET /recently-used`), or this device's own when the server can't be asked (SyncClient.recentlyUsedHere).
 * What imports and other people did is not in it. The rules are in sync_model/src/history.rs (UsesQuery).
 */
import { backendFetch, REST_BASE } from './apiBase';
import type { NamedNode } from './nodeMentions';

/** A node, when it was used last and in which table; what it is called, as far as known. */
export type UsedNode = {
  row_id: string;
  table_id: string;
  /** RFC 3339, UTC, microseconds: compares in time order as text (like a history entry's). */
  when: string;
} & Partial<NamedNode>;

/** The server's list, the latest first (no table: of every table). Throws when it can't be reached or refuses. */
export async function fetchRecentlyUsed(tableId: string | undefined, limit: number): Promise<UsedNode[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (tableId) params.set('table_id', tableId);
  const response = await backendFetch(`${REST_BASE}/recently-used?${params}`);
  if (!response.ok) throw new Error(`Could not read the recently used (${response.status}): ${await response.text()}`);
  return response.json() as Promise<UsedNode[]>;
}

/** The names the server told, as a history page keeps them on the device (for the next time, also offline). */
export const namesOf = (uses: readonly UsedNode[]): Record<string, NamedNode> => Object.fromEntries(
  uses.map(({ row_id, full_name, classes }) => [row_id, { full_name: full_name ?? '', classes: classes ?? [] }]),
);

/**
 * The server's list with what was used here since (not sent, or not logged yet). Older uses the server does not list
 * are left out: those nodes were deleted, or are no longer shared. No answer (`fromServer` null): this device's own.
 */
export function mergedUses(here: readonly UsedNode[], fromServer: readonly UsedNode[] | null): UsedNode[] {
  if (!fromServer) return [...here];
  const newest = fromServer[0]?.when ?? '';
  const names = new Map(fromServer.map((used) => [used.row_id, used]));
  const since = here.filter(({ when }) => when > newest).map((used) => ({ ...names.get(used.row_id), ...used }));
  const ids = new Set(since.map(({ row_id }) => row_id));
  return [...since, ...fromServer.filter(({ row_id }) => !ids.has(row_id))];
}
