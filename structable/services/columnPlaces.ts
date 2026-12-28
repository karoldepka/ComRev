import type { ApiCustomColumn } from '../types/table';

/** Where a column sits in the column tree: under what, and between which columns there. */
export type ColumnPlace = {
  /** Its group column, or the class / view it belongs to (null: not known here). */
  treeParentId: string | null;
  /** The group it is in; null: in none. */
  groupId: string | null;
  /** The column right before it there and the one right after it ('': none). */
  afterId: string;
  beforeId: string;
};

/** A column as it is made again after it was deleted: its settings, its place, and (a group) the columns in it. */
export type PlacedColumn = {
  column: ApiCustomColumn;
  place: ColumnPlace;
  /** The columns that go into it, each with where it sits until then (one moved elsewhere meanwhile stays there). */
  children: { id: string; from: string | null }[];
};

const groupOf = (column: ApiCustomColumn): string | null => column.parent_ids?.at(-1) ?? null;
const parentOf = (column: ApiCustomColumn | undefined): string | null => column?.tree_parent_id ?? null;

export function placeOfColumn(columns: readonly ApiCustomColumn[], columnId: string): ColumnPlace | null {
  const column = columns.find((candidate) => candidate.id === columnId);
  if (!column) return null;
  const siblings = columns.filter((candidate) => parentOf(candidate) === parentOf(column) && groupOf(candidate) === groupOf(column));
  const at = siblings.indexOf(column);
  return { treeParentId: parentOf(column), groupId: groupOf(column), afterId: siblings[at - 1]?.id ?? '', beforeId: siblings[at + 1]?.id ?? '' };
}

/** Column `columnId` (and its tree parent) after it moved into group `groupId` (null: out of any group, under `to`). */
function withColumnMoved(columns: readonly ApiCustomColumn[], columnId: string, groupId: string | null, to: string | null): ApiCustomColumn[] {
  return columns.map((column) => (column.id === columnId
    ? { ...column, parent_ids: groupId ? [groupId] : [], tree_parent_id: to ?? column.tree_parent_id }
    : column));
}

/** The column moved to a place, as the server puts it: after `afterId`; that one gone: before `beforeId`; both gone: last (after nothing: first). */
export function withColumnAt(columns: readonly ApiCustomColumn[], columnId: string, place: ColumnPlace): ApiCustomColumn[] {
  const moved = withColumnMoved(columns, columnId, place.groupId, place.treeParentId);
  const column = moved.find((candidate) => candidate.id === columnId);
  if (!column) return moved;
  const others = moved.filter((candidate) => candidate !== column);
  const siblingAt = (id: string) => (id ? others.findIndex((candidate) => candidate.id === id && parentOf(candidate) === parentOf(column)) : -1);
  const after = siblingAt(place.afterId);
  const before = siblingAt(place.beforeId);
  const first = place.afterId ? -1 : others.findIndex((candidate) => parentOf(candidate) === parentOf(column));
  const next = before >= 0 ? before : first;
  others.splice(after >= 0 ? after + 1 : next >= 0 ? next : others.length, 0, column);
  return others;
}

/** Columns without `columnIds`: a deleted group's columns stay, one level up (where the group was), as the server keeps them. */
export function withoutColumns(columns: readonly ApiCustomColumn[], columnIds: readonly string[]): ApiCustomColumn[] {
  const gone = new Set(columnIds);
  const byId = new Map(columns.map((column) => [column.id, column]));
  const movedUp = (column: ApiCustomColumn): ApiCustomColumn => {
    const groupId = groupOf(column);
    const group = groupId && gone.has(groupId) ? byId.get(groupId) : undefined;
    return group ? movedUp({ ...column, parent_ids: group.parent_ids ?? [], tree_parent_id: group.tree_parent_id }) : column;
  };
  return columns.filter((column) => !gone.has(column.id)).map(movedUp);
}

/** A column that leaves a group which is about to go: after which column it goes where the group is. */
export type MoveOut = { id: string; afterId: string };

/** Columns to delete, in order, each (a group) with the columns that go to its place first: those not deleted too. */
export function deletionSteps(columns: readonly ApiCustomColumn[], columnIds: readonly string[]): { group: ApiCustomColumn; movesOut: MoveOut[] }[] {
  const gone = new Set(columnIds);
  let left = columns;
  return columnIds.flatMap((columnId) => {
    const group = left.find((candidate) => candidate.id === columnId);
    if (!group) return [];
    const staying = left.filter((candidate) => groupOf(candidate) === columnId && !gone.has(candidate.id)).map(({ id }) => id);
    left = withoutColumns(left, [columnId]);
    return [{ group, movesOut: staying.map((id, index) => ({ id, afterId: staying[index - 1] ?? columnId })) }];
  });
}

/** A column about to be deleted, as it is to be made again. */
export function placedColumn(columns: readonly ApiCustomColumn[], columnId: string): PlacedColumn | null {
  const column = columns.find((candidate) => candidate.id === columnId);
  const place = placeOfColumn(columns, columnId);
  if (!column || !place) return null;
  return { column, place, children: columns.filter((candidate) => groupOf(candidate) === columnId).map(({ id }) => ({ id, from: place.treeParentId })) };
}

/** Those of a new or remade group's columns that are still where they are to be taken from, in order. */
export const childrenToTake = (columns: readonly ApiCustomColumn[], { children }: PlacedColumn): string[] =>
  children.filter(({ id, from }) => { const child = columns.find((column) => column.id === id); return child !== undefined && parentOf(child) === from; }).map(({ id }) => id);

/** Columns with one made (again) at its place, a group with its columns in it. */
export function withPlacedColumn(columns: readonly ApiCustomColumn[], placed: PlacedColumn): ApiCustomColumn[] {
  const { column, place } = placed;
  const childIds = childrenToTake(columns, placed);
  const there = withColumnAt([...columns.filter((candidate) => candidate.id !== column.id), column], column.id, place);
  return childIds.reduce((result, childId) => withColumnMoved(result, childId, column.id, column.id), there);
}
