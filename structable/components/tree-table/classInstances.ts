import type { DataRow } from '../../types/table';
import { HARDCODED_CLASSES } from '../../services/hardcodedClasses';
import { PARENT_CHILD_FIELD_ID, relationshipIds, rowClassIds } from './columns';

const SUPERCLASSES_FIELD_ID = 'superclasses';
const PART_OF_FIELD_ID = 'part_of';

export function classParentIds(row: DataRow | undefined): string[] {
  if (!row) return [];
  const ids = [
    ...relationshipIds(row, SUPERCLASSES_FIELD_ID),
    ...relationshipIds(row, PART_OF_FIELD_ID),
  ];
  for (const fieldId of [SUPERCLASSES_FIELD_ID, PART_OF_FIELD_ID]) {
    const value = row[fieldId];
    if (typeof value === 'string' && value) ids.push(value);
  }
  return [...new Set(ids)];
}

function hierarchyLinks(classRows: DataRow[]) {
  const parentsByChild = new Map<string, string[]>();
  const childrenByParent = new Map<string, string[]>();
  const add = (parentId: string, childId: string) => {
    childrenByParent.set(parentId, [...(childrenByParent.get(parentId) ?? []), childId]);
    parentsByChild.set(childId, [...(parentsByChild.get(childId) ?? []), parentId]);
  };
  for (const row of classRows) {
    const id = String(row['id'] ?? '');
    if (!id) continue;
    classParentIds(row).forEach((parentId) => add(parentId, id));
    relationshipIds(row, PARENT_CHILD_FIELD_ID).forEach((childId) => add(id, childId));
  }
  for (const cls of HARDCODED_CLASSES) cls.superclassIds.forEach((parentId) => add(parentId, cls.id));
  return { parentsByChild, childrenByParent };
}

/** [subclass, superclass] of every kind of link (superclasses, "part of", nested in the classes tree, set in code). */
export function classLinks(classRows: DataRow[]): [string, string][] {
  return [...hierarchyLinks(classRows).parentsByChild].flatMap(([classId, aboveIds]) => aboveIds.map((above): [string, string] => [classId, above]));
}

/** Children by each inherited-from class; one class can appear under multiple parents. */
export function classInheritanceChildrenByParent(classRows: DataRow[]): Map<string, string[]> {
  const childrenByParent = new Map<string, string[]>();
  const add = (parentId: string, childId: string) => {
    const children = childrenByParent.get(parentId) ?? [];
    if (!children.includes(childId)) childrenByParent.set(parentId, [...children, childId]);
  };
  for (const row of classRows) {
    const id = String(row['id'] ?? '');
    if (!id) continue;
    classParentIds(row).forEach((parentId) => add(parentId, id));
  }
  for (const cls of HARDCODED_CLASSES) cls.superclassIds.forEach((parentId) => add(parentId, cls.id));
  return childrenByParent;
}

function relatedClasses(classIds: string[], links: Map<string, string[]>): Set<string> {
  const found = new Set<string>();
  const stack = [...classIds];
  while (stack.length > 0) {
    const classId = stack.pop()!;
    if (found.has(classId)) continue;
    found.add(classId);
    stack.push(...(links.get(classId) ?? []));
  }
  return found;
}

/**
 * The given classes and all their subclasses: classes listing one of them as a superclass, and classes
 * nested under one of them in the classes tree (cycle-safe).
 */
export function classesWithSubclasses(classIds: string[], classRows: DataRow[]): Set<string> {
  return relatedClasses(classIds, hierarchyLinks(classRows).childrenByParent);
}

/** The given classes and every class they inherit from (superclasses, "part of", parents in the classes tree). */
export function classesWithSuperclasses(classIds: string[], classRows: DataRow[]): Set<string> {
  return relatedClasses(classIds, hierarchyLinks(classRows).parentsByChild);
}

/** Each seed's ancestors and descendant branches, without including siblings through a shared ancestor. */
export function classesInHierarchies(classIds: string[], classRows: DataRow[]): Set<string> {
  const { parentsByChild, childrenByParent } = hierarchyLinks(classRows);
  return new Set([
    ...relatedClasses(classIds, parentsByChild),
    ...relatedClasses(classIds, childrenByParent),
  ]);
}

/**
 * A node's effective classes: its own (as given), then every class they inherit from (by id), the order the
 * server keeps them in. Worked out here from this device's classes, so a change shows at once, offline too.
 */
export function effectiveClassIds(row: DataRow | undefined, classRows: DataRow[]): string[] {
  const own = rowClassIds(row);
  const inherited = [...classesWithSuperclasses(own, classRows)].filter((classId) => !own.includes(classId)).sort();
  return [...own, ...inherited];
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
