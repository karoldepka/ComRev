import type { DataRow } from '../../types/table';
import { HARDCODED_CLASSES } from '../../services/hardcodedClasses';
import { PARENT_CHILD_FIELD_ID, relationshipIds, rowClassIds } from './columns';

const SUPERCLASSES_FIELD_ID = 'superclasses';

/**
 * The given classes and all their subclasses: classes listing one of them as a superclass, and classes
 * nested under one of them in the classes tree (cycle-safe).
 */
export function classesWithSubclasses(classIds: string[], classRows: DataRow[]): Set<string> {
  const subclassIdsById = new Map<string, string[]>();
  const addSubclass = (classId: string, subclassId: string) => {
    subclassIdsById.set(classId, [...(subclassIdsById.get(classId) ?? []), subclassId]);
  };
  for (const row of classRows) {
    const id = String(row['id'] ?? '');
    relationshipIds(row, SUPERCLASSES_FIELD_ID).forEach((superclassId) => addSubclass(superclassId, id));
    relationshipIds(row, PARENT_CHILD_FIELD_ID).forEach((childId) => addSubclass(id, childId));
  }
  for (const cls of HARDCODED_CLASSES) {
    cls.superclassIds.forEach((superclassId) => addSubclass(superclassId, cls.id));
  }
  const found = new Set<string>();
  const stack = [...classIds];
  while (stack.length > 0) {
    const classId = stack.pop()!;
    if (found.has(classId)) continue;
    found.add(classId);
    stack.push(...(subclassIdsById.get(classId) ?? []));
  }
  return found;
}

/** Whether the row has one of `classIds` (an empty filter accepts every row). */
export function isInstanceOfAny(row: DataRow, classIds: Set<string>): boolean {
  return classIds.size === 0 || rowClassIds(row).some((classId) => classIds.has(classId));
}

/**
 * The rows a reference or matrix column can point to: its target table's rows, limited to its classes
 * (subclasses included); an unloaded table gives none yet.
 */
export function instancesFor(
  column: { refTableId?: string | null; refClassIds?: string[] },
  rowsByTable: Map<string, DataRow[]>,
  classRows: DataRow[],
): DataRow[] {
  if (!column.refTableId) return [];
  const classIds = classesWithSubclasses(column.refClassIds ?? [], classRows);
  return (rowsByTable.get(column.refTableId) ?? []).filter((row) => isInstanceOfAny(row, classIds));
}
