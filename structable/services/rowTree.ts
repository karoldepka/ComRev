import type { SyncClient } from './syncClient';
import type { DataRow, PagedResponse } from '../types/table';

/** Relation field holding a row's ordered child ids (same for data rows and the tables registry). */
export const PARENT_CHILD_FIELD = 'parent_child';

const PAGE_SIZE = 200; // server maximum per page

const rowId = (row: DataRow): string => String(row['id'] ?? '');

export const childIdsOf = (row: DataRow | undefined): string[] => {
  const value = row?.[PARENT_CHILD_FIELD];
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
};

const allRowsPage = (page: number) =>
  new URLSearchParams({ page: String(page), per_page: String(PAGE_SIZE), sort: 'when_created:asc' });

/** Every row of the table (all pages): moves must see parents that aren't on the loaded page. */
export async function fetchAllRows(api: SyncClient, tableId: string): Promise<DataRow[]> {
  return (await collectAllRows((params) => api.fetchDataRows(tableId, params)))!;
}

/** Every row from this device's copies (RAM, else IndexedDB); undefined when a page has no copy. */
export function cachedAllRows(api: SyncClient, tableId: string): Promise<DataRow[] | undefined> {
  return collectAllRows((params) => api.cachedDataRows(tableId, params));
}

/** Every row from this tab's RAM copies, synchronously; undefined when a page has no copy. */
export function peekAllRows(api: SyncClient, tableId: string): DataRow[] | undefined {
  const rows: DataRow[] = [];
  for (let page = 1; ; page++) {
    const payload = api.peekDataRows(tableId, allRowsPage(page));
    if (!payload) return undefined;
    rows.push(...payload.data);
    if (payload.data.length === 0 || rows.length >= payload.total) return rows;
  }
}

async function collectAllRows(readPage: (params: URLSearchParams) => Promise<PagedResponse | undefined>): Promise<DataRow[] | undefined> {
  const rows: DataRow[] = [];
  for (let page = 1; ; page++) {
    const payload = await readPage(allRowsPage(page));
    if (!payload) return undefined;
    rows.push(...payload.data);
    if (payload.data.length === 0 || rows.length >= payload.total) return rows;
  }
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
): { id: string; label: string; depth: number; parentId: string | null; path: string }[] {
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
    }));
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
  | { kind: 'remove'; parentId: string; itemId: string };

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
  return [...places, ...removes];
}

/** Send child edits (queued: stored on the device first, then synced). */
export async function applyChildEdits(api: SyncClient, tableId: string, edits: ChildEdit[]): Promise<void> {
  for (const edit of edits) {
    if (edit.kind === 'place') {
      await api.placeRelationItem(tableId, edit.parentId, PARENT_CHILD_FIELD, edit.itemId, edit.afterId, edit.beforeId);
    } else {
      await api.removeRelationItem(tableId, edit.parentId, PARENT_CHILD_FIELD, edit.itemId);
    }
  }
}

/** Persist a planned move of `itemId` (see planMove) as per-child edits. */
export function applyMove(api: SyncClient, tableId: string, itemId: string, changes: Map<string, string[]>, rows: DataRow[]): Promise<void> {
  const rowById = new Map(rows.map((row) => [rowId(row), row]));
  return applyChildEdits(api, tableId, childEditsForItem(itemId, changes, (parentId) => childIdsOf(rowById.get(parentId))));
}

/**
 * What a view zoomed into one node needs: `path` from the top down to the node, and `rows` = that path + the node's
 * descendants. Ancestors are kept (not displayed) so adding a row under one of them extends its real child list.
 */
export type SubtreeView = { rows: DataRow[]; path: DataRow[] };

/** Null when `focusId` is not a row of the table (e.g. deleted). Cycle-safe; a multi-parent node's path follows its first parent. */
export function subtreeView(rows: DataRow[], focusId: string): SubtreeView | null {
  const rowById = new Map(rows.map((row) => [rowId(row), row]));
  const focus = rowById.get(focusId);
  if (!focus) return null;
  const descendants = [...descendantIds(rows, focusId)]
    .map((id) => rowById.get(id))
    .filter((row): row is DataRow => !!row && rowId(row) !== focusId);

  const parentById = new Map<string, string>();
  for (const row of rows) for (const childId of childIdsOf(row)) if (!parentById.has(childId)) parentById.set(childId, rowId(row));
  const path = [focus];
  const seen = new Set([focusId]);
  for (let parentId = parentById.get(focusId); parentId && !seen.has(parentId); parentId = parentById.get(parentId)) {
    seen.add(parentId);
    const parent = rowById.get(parentId);
    if (!parent) break;
    path.unshift(parent);
  }
  return { rows: [...path, ...descendants], path };
}
