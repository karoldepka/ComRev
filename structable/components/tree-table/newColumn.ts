import type { AddColumnPayload } from '../AddColumnDialog';
import type { ApiCustomColumn, ApiTable } from '../../types/table';
import { columnTypesForDataType } from './columns';

/** The column the Add column dialog describes, placed after `positionAfter` (null: first). */
export function newColumnFromPayload(id: string, positionAfter: string | null, payload: AddColumnPayload): ApiCustomColumn {
  const groupId = payload.parentGroupId;
  const typeMetadata = columnTypesForDataType(payload.columnType, payload.matrixValueType, payload.ratingMax);
  const isGroup = payload.columnType === 'group';
  return {
    id,
    title: payload.title.trim(),
    description: payload.description,
    expression: payload.expression,
    position_before: null,
    position_after: positionAfter,
    read_only: isGroup,
    readOnly: isGroup,
    is_frozen: false,
    is_group: isGroup,
    parent_ids: groupId ? [groupId] : [],
    tree_parent_id: groupId ?? payload.ownerId,
    owner_ids: [payload.ownerId],
    types: typeMetadata.types,
    data_types: typeMetadata.data_types,
    ref_table_id: payload.refTableId,
    ref_class_ids: payload.refClassIds,
    ...(payload.required ? { required: true } : {}),
  };
}

/** What `createCustomColumn` sends for a new column. */
export function columnCreateBody(col: ApiCustomColumn) {
  return {
    title: col.title,
    description: col.description,
    expression: col.expression,
    position_before: col.position_before,
    position_after: col.position_after,
    is_group: col.is_group,
    parent_ids: col.parent_ids,
    types: col.types,
    data_types: col.data_types,
    ref_table_id: col.ref_table_id,
    ref_class_ids: col.ref_class_ids ?? [],
  };
}

/**
 * The classes a column added to view `tableId` can become an attribute of, named like their default views (a class's
 * default view has the class's id) until the classes themselves are loaded. The tables registry is no class view: none.
 */
export function columnOwnerClasses(tables: ApiTable[], tableId: string): { id: string; label: string }[] {
  if (tableId === 'tables') return [];
  const view = tables.find((table) => table.id === tableId);
  return (view?.class_ids ?? [tableId]).map((id) => ({ id, label: tables.find((table) => table.id === id)?.title || id }));
}
