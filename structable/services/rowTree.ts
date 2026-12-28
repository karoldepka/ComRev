import { ALL_ROWS, cachedTablePage, fetchTablePage, peekTablePage } from './pagedRows';
import type { SyncClient } from './syncClient';
import { PARENT_CHILD_FIELD, type ChildPlace, type DataRow } from '../types/table';
import logger from '../utils/logger';

export { PARENT_CHILD_FIELD };

const rowId = (row: DataRow): string => String(row['id'] ?? '');

export const childIdsOf = (row: DataRow | undefined): string[] => {
  const value = row?.[PARENT_CHILD_FIELD];
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
};

/** In the order they were made: one added while the pages are read comes last, moving none to another page. */
const OLDEST_FIRST = new URLSearchParams({ page: '1', per_page: '200', sort: 'when_created:asc' });

/** Every row of the table: moves must see parents that aren't on the loaded page. */
export async function fetchAllRows(api: SyncClient, tableId: string): Promise<DataRow[]> {
  const fetchPage = (params: URLSearchParams) => api.fetchDataRows(tableId, params);
  const peekPage = (params: URLSearchParams) => api.peekDataRows(tableId, params);
  return (await fetchTablePage(fetchPage, peekPage, OLDEST_FIRST, 1, ALL_ROWS)).data;
}

/**
 * The nodes of a class (not those of its subclasses): the rows of its default view (which has the class's id)
 * that carry it; the view also lists their unclassed children.
 */
export async function classInstanceRows(api: SyncClient, classId: string): Promise<DataRow[]> {
  return (await fetchAllRows(api, classId)).filter((row) => {
    const classes = row['classes'];
    return Array.isArray(classes) && classes.includes(classId);
  });
}

/** Every row from this device's copies (RAM, else IndexedDB); undefined when a page has no copy. */
export async function cachedAllRows(api: SyncClient, tableId: string): Promise<DataRow[] | undefined> {
  return (await cachedTablePage((params) => api.cachedDataRows(tableId, params), OLDEST_FIRST, 1, ALL_ROWS))?.data;
}

/** Every row from this tab's RAM copies, synchronously; undefined when a page has no copy. */
export function peekAllRows(api: SyncClient, tableId: string): DataRow[] | undefined {
  return peekTablePage((params) => api.peekDataRows(tableId, params), OLDEST_FIRST, 1, ALL_ROWS)?.data;
}

/** `rows` with each of `shown` (rows on screen: at least as new, local edits included) in place of its copy. */
function withShownRows(rows: DataRow[], shown: DataRow[]): DataRow[] {
  const shownById = new Map(shown.map((row) => [rowId(row), row]));
  const read = new Set(rows.map(rowId));
  return [...rows.map((row) => shownById.get(rowId(row)) ?? row), ...shown.filter((row) => !read.has(rowId(row)))];
}

/**
 * Every row of the table now, from this tab's copies (with `shown` in place of theirs); undefined when this tab
 * does not hold the whole table. Lets a move or paste happen at once, without waiting for the network.
 */
export function wholeTableRowsNow(api: SyncClient, tableId: string, shown: DataRow[]): DataRow[] | undefined {
  const local = peekAllRows(api, tableId);
  return local && withShownRows(local, shown);
}

/**
 * Every row of the table as this device has it: this tab's copies, else this device's (IndexedDB), else the
 * server's; the rows on screen (`shown()`) replace their copies. A move must see every parent of the moved node,
 * and a zoomed view or a page holds only some of them. Never fails: at worst, the rows on screen.
 */
export async function wholeTableRows(api: SyncClient, tableId: string, shown: () => DataRow[], purpose: string): Promise<DataRow[]> {
  const now = wholeTableRowsNow(api, tableId, shown());
  if (now) return now;
  const cached = await cachedAllRows(api, tableId).catch((error: unknown) => {
    logger.warn({ error: String(error), purpose }, 'could not read the table kept on this device');
    return undefined;
  });
  if (cached) return withShownRows(cached, shown());
  const fetched = await fetchAllRows(api, tableId).catch((error: unknown) => {
    logger.warn({ error: String(error), purpose }, 'could not load the whole table; using the rows on screen');
    return [];
  });
  return withShownRows(fetched, shown());
}

/**
 * `rootIds` and every node under them, from `rows` (cycle-safe); `complete` is false when a child is not among
 * `rows` (e.g. on another page), so the caller can read the whole table instead.
 */
export function subtreeRows(rows: DataRow[], rootIds: string[]): { nodes: DataRow[]; complete: boolean } {
  const byId = new Map(rows.map((row) => [rowId(row), row]));
  const nodes: DataRow[] = [];
  const seen = new Set<string>();
  let complete = true;
  const stack = [...rootIds].reverse();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (!node) { complete = false; continue; }
    nodes.push(node);
    stack.push(...[...childIdsOf(node)].reverse());
  }
  return { nodes, complete };
}

/** A node's own identity, history and place: not copied with its content, nor typed in for a new node. */
export const NOT_COPIED_FIELDS = new Set([
  'id', 'table_id', 'when_created', 'who_created', 'when_last_modified', 'when_last_touched', 'who_last_modified',
  'modify_count', 'position', 'user_ids_can_read', 'when_deleted', 'effective_classes',
]);

/**
 * Fresh copies of the subtrees under `rootIds`: new ids, the same content (minus `skipFields`), the same tree
 * among the copies (children outside the copied nodes are left out). `idOfCopy`: each node's copy.
 */
export function copySubtrees(
  nodes: DataRow[],
  rootIds: string[],
  newId: () => string,
  skipFields: ReadonlySet<string> = new Set(),
): { rows: DataRow[]; rootIds: string[]; idOfCopy: ReadonlyMap<string, string> } {
  const ids = new Map(nodes.map((node) => [rowId(node), newId()]));
  const rows = nodes.map((node) => {
    const copy: DataRow = {};
    for (const [field, value] of Object.entries(node)) {
      if (!NOT_COPIED_FIELDS.has(field) && !skipFields.has(field)) copy[field] = value;
    }
    copy['id'] = ids.get(rowId(node))!;
    copy[PARENT_CHILD_FIELD] = childIdsOf(node).filter((id) => ids.has(id)).map((id) => ids.get(id)!);
    return copy;
  });
  return { rows, rootIds: rootIds.map((id) => ids.get(id)).filter((id): id is string => Boolean(id)), idOfCopy: ids };
}

/** A node to make, and where (nowhere: at the top level). */
export type Creation = { row: DataRow; under?: ChildPlace };

/**
 * How to make copied subtrees under `parentId` (null: at the top level) after `afterId` ('': first): each node in the
 * one it stands in, parents first, so that none is ever without its place, or open to others than its parent is.
 * `places`: of the nodes that stand in several, their further places.
 */
export function creationsOf(rows: DataRow[], rootIds: string[], parentId: string | null, afterId: string): { creations: Creation[]; places: ChildEdit[] } {
  const rowById = new Map(rows.map((row) => [rowId(row), row]));
  const inParent = (parent: string, ids: string[], before: string) => ids.map((id, at) => ({ id, under: { parentId: parent, afterId: ids[at - 1] ?? before } }));
  const waiting: { id: string; under?: ChildPlace }[] = parentId === null ? rootIds.map((id) => ({ id })) : inParent(parentId, rootIds, afterId);
  const made = new Set<string>();
  const creations: Creation[] = [];
  const places: ChildEdit[] = [];
  for (const { id, under } of waiting) {
    const row = rowById.get(id);
    if (!row) continue;
    if (made.has(id)) {
      if (under) places.push({ kind: 'place', parentId: under.parentId, itemId: id, afterId: under.afterId ?? '', beforeId: '' });
      continue;
    }
    made.add(id);
    creations.push({ row, under });
    waiting.push(...inParent(id, childIdsOf(row), ''));
  }
  return { creations, places };
}

/** Where a new node goes that stands among `childIds` (its parent's children, with it). */
export function placeAmong(parentId: string, childIds: readonly string[], id: string): ChildPlace {
  const at = childIds.indexOf(id);
  return { parentId, afterId: childIds[at - 1], beforeId: childIds[at + 1] };
}

/** Ids of all rows below `id` in the tree (cycle-safe). */
export function descendantIds(rows: DataRow[], id: string): Set<string> {
  const childrenById = new Map(rows.map((row) => [rowId(row), childIdsOf(row)]));
  const found = new Set<string>();
  const stack = [...(childrenById.get(id) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop()!;
    if (found.has(next)) continue;
    found.add(next);
    stack.push(...(childrenById.get(next) ?? []));
  }
  return found;
}

/** Rows as a tree-ordered picker list (depth + parentId), leaving out `excludeIds`. */
export function treePickerItems(
  rows: DataRow[],
  excludeIds: Set<string>,
  label: (row: DataRow) => string,
  /** Shown but not pickable, with the reason (e.g. "it would be inside itself"). */
  disabled: ReadonlyMap<string, string> = new Map(),
): { id: string; label: string; depth: number; parentId: string | null; path: string; disabled?: boolean; disabledReason?: string }[] {
  const parentById = new Map<string, string>();
  for (const row of rows) for (const childId of childIdsOf(row)) if (!parentById.has(childId)) parentById.set(childId, rowId(row));
  const depthOf = (id: string, seen = new Set<string>()): number => {
    const parentId = parentById.get(id);
    if (!parentId || seen.has(parentId)) return 0;
    seen.add(id);
    return 1 + depthOf(parentId, seen);
  };
  const rowById = new Map(rows.map((row) => [rowId(row), row]));
  /** "Plan › Q1": the ancestors' labels, top down (cycle-safe; first parent of a multi-parent node). */
  const pathOf = (id: string): string => {
    const labels: string[] = [];
    const seen = new Set([id]);
    for (let parentId = parentById.get(id); parentId && !seen.has(parentId); parentId = parentById.get(parentId)) {
      seen.add(parentId);
      const parent = rowById.get(parentId);
      if (parent) labels.unshift(label(parent));
    }
    return labels.join(' › ');
  };
  return rows
    .filter((row) => rowId(row) && !excludeIds.has(rowId(row)))
    .map((row) => ({
      id: rowId(row), label: label(row), depth: depthOf(rowId(row)), parentId: parentById.get(rowId(row)) ?? null, path: pathOf(rowId(row)),
      ...(disabled.has(rowId(row)) ? { disabled: true, disabledReason: disabled.get(rowId(row)) } : {}),
    }));
}

/** Every node above any of `ids` (through any of its parents), cycle-safe. */
export function ancestorIds(rows: DataRow[], ids: readonly string[] | ReadonlySet<string>): Set<string> {
  const parentsOf = new Map<string, string[]>();
  for (const row of rows) for (const childId of childIdsOf(row)) parentsOf.set(childId, [...(parentsOf.get(childId) ?? []), rowId(row)]);
  const found = new Set<string>();
  const stack = [...ids].flatMap((id) => parentsOf.get(id) ?? []);
  while (stack.length > 0) {
    const next = stack.pop()!;
    if (found.has(next)) continue;
    found.add(next);
    stack.push(...(parentsOf.get(next) ?? []));
  }
  return found;
}

/**
 * The `matching` ones of `rows` in their places in the tree: with the nodes above them, whose ids are `leading` when
 * they are here for that only.
 */
export function matchesInTree(rows: DataRow[], matching: DataRow[]): { rows: DataRow[]; leading: Set<string> } {
  const matchingIds = new Set(matching.map(rowId));
  const leading = ancestorIds(rows, matchingIds);
  matchingIds.forEach((id) => leading.delete(id));
  return { rows: rows.filter((row) => matchingIds.has(rowId(row)) || leading.has(rowId(row))), leading };
}

/**
 * New parent_child lists that make `id` a child of `newParentId` (null = top level) and of nothing else.
 * Returns only the rows that change; throws if the move would create a cycle.
 */
export function planMove(rows: DataRow[], id: string, newParentId: string | null): Map<string, string[]> {
  if (newParentId === id || (newParentId && descendantIds(rows, id).has(newParentId))) {
    throw new Error('Cannot move a row under itself or one of its descendants');
  }
  const changes = new Map<string, string[]>();
  for (const row of rows) {
    const parentId = rowId(row);
    const childIds = childIdsOf(row);
    if (parentId === newParentId) {
      if (!childIds.includes(id)) changes.set(parentId, [...childIds, id]);
    } else if (childIds.includes(id)) {
      changes.set(parentId, childIds.filter((childId) => childId !== id));
    }
  }
  return changes;
}

/** One change to one parent's children: place the item between neighbours, or remove it. */
export type ChildEdit =
  | { kind: 'place'; parentId: string; itemId: string; afterId: string; beforeId: string }
  | { kind: 'remove'; parentId: string; itemId: string }
  | { kind: 'move'; fromParentId: string; parentId: string; itemId: string; afterId: string; beforeId: string };

/**
 * The per-child edits that turn each parent's old children list into its new one for ONE moved/added item.
 * Never the whole list: concurrent edits of other children (another device) survive. The item is placed
 * relative to both neighbours (the server falls back to the second if the first moved meanwhile).
 * Places come first, so a failure part-way never leaves the item without a parent.
 */
export function childEditsForItem(itemId: string, newLists: Map<string, string[]>, oldListOf: (parentId: string) => string[]): ChildEdit[] {
  const places: ChildEdit[] = [];
  const removes: ChildEdit[] = [];
  for (const [parentId, next] of newLists) {
    const previous = oldListOf(parentId);
    const at = next.indexOf(itemId);
    if (at >= 0) {
      const afterId = next[at - 1] ?? '';
      const beforeId = next[at + 1] ?? '';
      const was = previous.indexOf(itemId);
      const unchanged = was >= 0 && (previous[was - 1] ?? '') === afterId && (previous[was + 1] ?? '') === beforeId;
      if (!unchanged) places.push({ kind: 'place', parentId, itemId, afterId, beforeId });
    } else if (previous.includes(itemId)) {
      removes.push({ kind: 'remove', parentId, itemId });
    }
  }
  return asOneMove(places, removes) ?? [...places, ...removes];
}

/**
 * Out of one parent and into another = ONE move op: atomic on the server, and of two devices moving the same
 * node concurrently the later move wins (two separate place + remove ops would leave it under both).
 */
function asOneMove(places: ChildEdit[], removes: ChildEdit[]): ChildEdit[] | null {
  const [place] = places;
  const [remove] = removes;
  if (places.length !== 1 || removes.length !== 1 || place.kind !== 'place' || remove.kind !== 'remove') return null;
  return [{ kind: 'move', fromParentId: remove.parentId, parentId: place.parentId, itemId: place.itemId, afterId: place.afterId, beforeId: place.beforeId }];
}

/**
 * A whole new children list for one parent (e.g. picked in the reference editor or pasted) as per-child edits:
 * removes, then places. The longest run of items already in the new order stays put; every other item is
 * placed (in the new order) after its new predecessor, which is in place by then. The server only adds from a
 * whole list, so a removal must be its own edit.
 */
export function childEditsForList(parentId: string, previous: string[], next: string[]): ChildEdit[] {
  const removes: ChildEdit[] = previous.filter((id) => !next.includes(id)).map((itemId) => ({ kind: 'remove', parentId, itemId }));
  const staying = itemsAlreadyInOrder(previous, next);
  const places: ChildEdit[] = [];
  next.forEach((itemId, at) => {
    if (staying.has(itemId)) return;
    // Anchored before an item that stays (not the next one, which may itself still move).
    const beforeId = next.slice(at + 1).find((id) => staying.has(id)) ?? '';
    places.push({ kind: 'place', parentId, itemId, afterId: next[at - 1] ?? '', beforeId });
  });
  return [...removes, ...places];
}

/** The largest set of items of `next` that are already in that order in `previous` (longest increasing subsequence). */
function itemsAlreadyInOrder(previous: string[], next: string[]): Set<string> {
  const indexes = next.map((id) => previous.indexOf(id)).filter((index) => index >= 0);
  const tails: number[] = [];
  const tailAt: number[] = [];
  const predecessor: number[] = [];
  indexes.forEach((value, at) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle] < value) low = middle + 1;
      else high = middle;
    }
    tails[low] = value;
    tailAt[low] = at;
    predecessor[at] = low > 0 ? tailAt[low - 1] : -1;
  });
  const staying = new Set<string>();
  for (let at = tails.length > 0 ? tailAt[tails.length - 1] : -1; at >= 0; at = predecessor[at]) staying.add(previous[indexes[at]]);
  return staying;
}

/**
 * Send child edits. All are on the device's queue, in this order, when this returns (what it returns settles once they
 * are sent): waiting for one before the next would lose the rest when the page is closed offline.
 */
export async function applyChildEdits(api: SyncClient, tableId: string, edits: ChildEdit[]): Promise<void> {
  await Promise.all(edits.map((edit) => {
    if (edit.kind === 'place') return api.placeRelationItem(tableId, edit.parentId, PARENT_CHILD_FIELD, edit.itemId, edit.afterId, edit.beforeId);
    if (edit.kind === 'move') return api.moveRelationItem(tableId, edit.fromParentId, edit.parentId, PARENT_CHILD_FIELD, edit.itemId, edit.afterId, edit.beforeId);
    return api.removeRelationItem(tableId, edit.parentId, PARENT_CHILD_FIELD, edit.itemId);
  }));
}

/** Persist a planned move of `itemId` (see planMove) as per-child edits. */
export function applyMove(api: SyncClient, tableId: string, itemId: string, changes: Map<string, string[]>, rows: DataRow[]): Promise<void> {
  const rowById = new Map(rows.map((row) => [rowId(row), row]));
  return applyChildEdits(api, tableId, childEditsForItem(itemId, changes, (parentId) => childIdsOf(rowById.get(parentId))));
}

/**
 * What a view zoomed into one node needs: `path` from the top down to the node, and `rows` = that path + the node's
 * descendants, in outline order. Ancestors are kept (not displayed) so adding a row under one of them extends its real child list.
 */
export type SubtreeView = { rows: DataRow[]; path: DataRow[] };

/** Null when `focusId` is not a row of the table (e.g. deleted). Cycle-safe; a multi-parent node's path follows its first parent. */
export function subtreeView(rows: DataRow[], focusId: string): SubtreeView | null {
  const rowById = new Map(rows.map((row) => [rowId(row), row]));
  const focus = rowById.get(focusId);
  if (!focus) return null;
  const descendants = subtreeRows(rows, [focusId]).nodes.slice(1);
  const path = [...ancestorPath(rowById, firstParents(rows), focusId), focus];
  return { rows: [...path, ...descendants], path };
}

/** Each node's first parent (a multi-parent node's path follows its first). */
function firstParents(rows: DataRow[]): Map<string, string> {
  const parentById = new Map<string, string>();
  for (const row of rows) for (const childId of childIdsOf(row)) if (!parentById.has(childId)) parentById.set(childId, rowId(row));
  return parentById;
}

/** Top-down ancestors of `id` (not `id` itself), cycle-safe; stops at a parent not in `rowById`. */
function ancestorPath(rowById: Map<string, DataRow>, parentById: Map<string, string>, id: string): DataRow[] {
  const path: DataRow[] = [];
  const seen = new Set([id]);
  for (let parentId = parentById.get(id); parentId && !seen.has(parentId); parentId = parentById.get(parentId)) {
    seen.add(parentId);
    const parent = rowById.get(parentId);
    if (!parent) break;
    path.unshift(parent);
  }
  return path;
}

/** Top-down ancestors of each of `ids` that has any (e.g. a search match shown without its parents). */
export function ancestorPaths(rows: DataRow[], ids: string[]): Map<string, DataRow[]> {
  const rowById = new Map(rows.map((row) => [rowId(row), row]));
  const parentById = firstParents(rows);
  const paths = new Map<string, DataRow[]>();
  for (const id of ids) {
    const path = ancestorPath(rowById, parentById, id);
    if (path.length > 0) paths.set(id, path);
  }
  return paths;
}
