/**
 * Sorting by several columns (Sheets' "Sort range" with "add another sort column", Airtable's sorts): the sort by
 * one column, then by others ("then by"), each breaking the ties of the ones before. The server and this device
 * both read the levels from one `sort` param (`col:dir[:type]`, comma-separated: services/localRowQuery.ts).
 */
import type { StoredSort } from './localStore';

export type SortDirection = StoredSort['dir'];

/** "Then by" levels with `level` set: in its place when its column is there already, otherwise last. */
export function withThenBy(primary: StoredSort, thenBy: readonly StoredSort[], level: StoredSort): StoredSort[] {
  if (level.col === primary.col) return [...thenBy];
  return thenBy.some((existing) => existing.col === level.col)
    ? thenBy.map((existing) => (existing.col === level.col ? level : existing))
    : [...thenBy, level];
}

/** The levels without column `col`: the next level becomes the first when it was the first; null when none is left. */
export function withoutSortColumn(primary: StoredSort, thenBy: readonly StoredSort[], col: string): { primary: StoredSort; thenBy: StoredSort[] } | null {
  if (primary.col !== col) return { primary, thenBy: thenBy.filter((level) => level.col !== col) };
  const [next, ...rest] = thenBy;
  return next ? { primary: next, thenBy: rest } : null;
}

/** "Then by" levels that still apply under `primary`: none on its own column, nor on columns not in the table. */
export function thenByUnder(primary: StoredSort, thenBy: readonly StoredSort[], hasColumn: (col: string) => boolean): StoredSort[] {
  return thenBy.filter((level) => level.col !== primary.col && hasColumn(level.col));
}

/** A column's place among the levels: 1 for the first, 2 for the first "then by"…; 0 when it is not sorted by. */
export function sortLevelOf(primary: StoredSort, thenBy: readonly StoredSort[], col: string): number {
  if (primary.col === col) return 1;
  const index = thenBy.findIndex((level) => level.col === col);
  return index < 0 ? 0 : index + 2;
}
