import type { DataRow } from '../types/table';

/**
 * Manual row order. Top-level rows carry a fractional-index key in the built-in `position` field, computed by
 * the server when a row is placed (place_row: "after A / before B"), so a move is one small op.
 * Child rows are ordered by their parent's `parent_child` list instead.
 */
export const POSITION_FIELD = 'position';
export const MANUAL_ORDER_SORT = { col: POSITION_FIELD, dir: 'asc' } as const;

export type MoveDelta = -1 | 1;

const rowId = (row: DataRow): string => String(row['id'] ?? '');
export const positionOf = (row: DataRow): string | null => {
  const value = row[POSITION_FIELD];
  return typeof value === 'string' && value ? value : null;
};

/** Keys compare bytewise (backend uses COLLATE "C"); JS `<` on ASCII strings agrees. */
const compareKeys = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `childIds` with `id` placed at index `to` of the visible siblings' final order (hidden ids keep their slots).
 * Null = nothing to move.
 */
export function planChildPlace(childIds: string[], visibleSiblingIds: string[], id: string, to: number): string[] | null {
  const from = visibleSiblingIds.indexOf(id);
  const others = visibleSiblingIds.filter((siblingId) => siblingId !== id);
  if (from < 0 || to === from || to < 0 || to > others.length || !childIds.includes(id) || others.length === 0) return null;
  const next = childIds.filter((childId) => childId !== id);
  const insertAt = to < others.length ? next.indexOf(others[to]) : next.indexOf(others[others.length - 1]) + 1;
  next.splice(insertAt, 0, id);
  return next;
}

/** Rows in manual order: positioned rows by key, then the rest in their current (creation) order. */
/** `rows` with `rowId` moved right after `afterId` (else right before `beforeId`, else first). */
export function moveRowInList(rows: DataRow[], rowId: string, afterId: string, beforeId: string): DataRow[] {
  const idOf = (row: DataRow) => String(row['id'] ?? '');
  const moving = rows.find((row) => idOf(row) === rowId);
  if (!moving) return rows;
  const rest = rows.filter((row) => row !== moving);
  const after = afterId ? rest.findIndex((row) => idOf(row) === afterId) : -1;
  const before = beforeId ? rest.findIndex((row) => idOf(row) === beforeId) : -1;
  const at = after >= 0 ? after + 1 : before >= 0 ? before : 0;
  return [...rest.slice(0, at), moving, ...rest.slice(at)];
}

export function sortByPosition(rows: DataRow[]): DataRow[] {
  return rows
    .map((row, index) => ({ row, index, key: positionOf(row) }))
    .sort((a, b) => (a.key && b.key ? compareKeys(a.key, b.key) : a.key ? -1 : b.key ? 1 : 0) || a.index - b.index)
    .map(({ row }) => row);
}
