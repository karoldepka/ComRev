import { CLASS_ICON_COLUMN_ID } from '../../services/hardcodedClasses';
import type { DataRow, RowClass } from '../../types/table';
import { PARENT_CHILD_FIELD_ID, relationshipIds } from './columns';

/** How a class shows on a node's handle: its icon (an emoji), else its initial in its colour. */
export type ClassBadge = { id: string; name: string; color: string; icon: string | null };

export const DEFAULT_CLASS_COLOR = '#6366f1';
const SUPERCLASSES_FIELD_ID = 'superclasses';

/**
 * Badge per class id. A class without its own icon inherits the first one found up its superclasses,
 * then up its parents in the classes tree (everything is an object: icons are an ordinary `icon` cell).
 */
export function buildClassBadges(rowClasses: RowClass[], classRows: DataRow[]): Map<string, ClassBadge> {
  const rowById = new Map(classRows.map((row) => [String(row['id'] ?? ''), row]));
  const treeParentsById = new Map<string, string[]>();
  for (const row of classRows) {
    for (const childId of relationshipIds(row, PARENT_CHILD_FIELD_ID)) {
      treeParentsById.set(childId, [...(treeParentsById.get(childId) ?? []), String(row['id'] ?? '')]);
    }
  }
  const iconOf = (classId: string, seen: Set<string>): string | null => {
    if (seen.has(classId)) return null;
    seen.add(classId);
    const row = rowById.get(classId);
    const own = row?.[CLASS_ICON_COLUMN_ID];
    if (typeof own === 'string' && own.trim()) return own.trim();
    const ancestors = [...relationshipIds(row, SUPERCLASSES_FIELD_ID), ...(treeParentsById.get(classId) ?? [])];
    for (const ancestorId of ancestors) {
      const icon = iconOf(ancestorId, seen);
      if (icon) return icon;
    }
    return null;
  };
  return new Map(rowClasses.map((cls) => [cls.id, {
    id: cls.id,
    name: cls.name,
    color: cls.color ?? DEFAULT_CLASS_COLOR,
    icon: iconOf(cls.id, new Set()),
  }]));
}
