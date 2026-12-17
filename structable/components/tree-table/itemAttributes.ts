import { HARDCODED_CLASS_IDS } from '../../services/hardcodedClasses';
import type { ApiCustomColumn, DataRow } from '../../types/table';
import { classesWithSuperclasses } from './classInstances';
import { rowClassIds } from './columns';

/** What decides whether an item has an attribute: the view it is shown in and all classes. */
export type AttributeScope = { viewId: string; viewClassIds: readonly string[]; classRows: DataRow[] };

/**
 * Whether an item has a column's attribute: the column belongs to one of the item's classes or to a class they
 * inherit from. Every item has the built-in columns and those of the view itself; an item of no class has all.
 */
export function attributeCheck({ viewId, viewClassIds, classRows }: AttributeScope) {
  const classIds = new Set([...HARDCODED_CLASS_IDS, ...classRows.map((row) => String(row['id'] ?? ''))]);
  const lineages = new Map<string, Set<string>>();
  const lineageOf = (itemClassIds: string[]): Set<string> => {
    const key = itemClassIds.join('|');
    const known = lineages.get(key) ?? classesWithSuperclasses(itemClassIds, classRows);
    lineages.set(key, known);
    return known;
  };
  const isForEveryItem = (ownerId: string) => !classIds.has(ownerId) || (ownerId === viewId && !viewClassIds.includes(viewId));

  return (row: DataRow, column: ApiCustomColumn | undefined): boolean => {
    const owners = column?.owner_ids ?? [];
    const itemClassIds = rowClassIds(row);
    if (classRows.length === 0 || owners.length === 0 || itemClassIds.length === 0) return true;
    const lineage = lineageOf(itemClassIds);
    return owners.some((ownerId) => isForEveryItem(ownerId) || lineage.has(ownerId));
  };
}
