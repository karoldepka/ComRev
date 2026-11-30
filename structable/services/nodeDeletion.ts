import type { DataRow } from '../types/table';
import { childIdsOf } from './rowTree';

const rowId = (row: DataRow): string => String(row['id'] ?? '');

/**
 * The nodes deleting `rootIds` removes: the roots and everything under them (like Workflowy), except a node
 * that also lives under a parent that stays (a mirror) — it keeps that place, with its own subtree.
 * `rows` must be the whole table (children may live on other pages). Roots first, then their descendants.
 */
export function nodesToDelete(rootIds: string[], rows: DataRow[]): string[] {
  const childrenById = new Map(rows.map((row) => [rowId(row), childIdsOf(row)]));
  const parentsById = new Map<string, string[]>();
  for (const [parentId, childIds] of childrenById) {
    for (const childId of childIds) parentsById.set(childId, [...(parentsById.get(childId) ?? []), parentId]);
  }
  const deleting = new Set(rootIds);
  const order = [...new Set(rootIds)];
  // Repeat until stable: a child goes once every parent it has is going.
  for (let changed = true; changed;) {
    changed = false;
    for (const parentId of [...order]) {
      for (const childId of childrenById.get(parentId) ?? []) {
        if (deleting.has(childId) || !childrenById.has(childId)) continue;
        if ((parentsById.get(childId) ?? []).every((id) => deleting.has(id))) {
          deleting.add(childId);
          order.push(childId);
          changed = true;
        }
      }
    }
  }
  return order;
}

/** Every deleted row of the table (the recycle bin), newest deletion first. */
export async function fetchDeletedRows(
  fetchPage: (params: URLSearchParams) => Promise<{ data: DataRow[]; total: number }>,
): Promise<DataRow[]> {
  const rows: DataRow[] = [];
  for (let page = 1; ; page++) {
    const payload = await fetchPage(new URLSearchParams({ deleted: 'only', page: String(page), per_page: '200' }));
    rows.push(...payload.data);
    if (payload.data.length === 0 || rows.length >= payload.total) return rows;
  }
}

/**
 * What restoring `rootIds` brings back: the roots and the deleted nodes under them (deleting took the whole
 * subtree, restoring returns it). Roots first.
 */
export function nodesToRestore(rootIds: string[], deletedRows: DataRow[]): string[] {
  const deleted = new Map(deletedRows.map((row) => [rowId(row), row]));
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id) || !deleted.has(id)) return;
    seen.add(id);
    order.push(id);
    childIdsOf(deleted.get(id)).forEach(visit);
  };
  rootIds.forEach(visit);
  return order;
}
