import { columnSettingValue, type ApiCustomColumn, type ColumnSetting } from '../../types/table';
import type { ColumnPropertiesPayload } from '../ColumnPropertiesDialog';
import { columnTypesForDataType } from './columns';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The types the properties dialog chose; null: not changed there. */
function chosenTypes({ columnType, freeformType, matrixValueType }: ColumnPropertiesPayload) {
  if (columnType === 'freeform' && freeformType?.trim()) return { types: [freeformType.trim()], data_types: ['text'] };
  return columnType ? columnTypesForDataType(columnType, matrixValueType) : null;
}

/** What the properties dialog changed of a column (its formula apart): each one cell of the column node. */
export function columnPropertyChanges(current: ApiCustomColumn | undefined, payload: ColumnPropertiesPayload): [ColumnSetting, unknown][] {
  const changes: [ColumnSetting, unknown][] = [];
  if (payload.title !== undefined && columnSettingValue('full_name', payload.title) !== (current?.title ?? null)) changes.push(['full_name', payload.title]);
  if (payload.description !== undefined) changes.push(['description', payload.description]);
  if (!same(payload.source_path ?? [], current?.source_path ?? [])) changes.push(['source_path', payload.source_path]);
  const chosen = chosenTypes(payload);
  const typeChanged = chosen && !(same(chosen.types, current?.types ?? ['text']) && same(chosen.data_types, current?.data_types ?? ['text']));
  if (typeChanged) changes.push(['types', chosen.types], ['data_types', chosen.data_types]);
  if (payload.refClassIds && !same(payload.refClassIds, current?.ref_class_ids ?? [])) changes.push(['ref_class_ids', payload.refClassIds]);
  if (payload.required !== undefined && payload.required !== Boolean(current?.required)) changes.push(['required', payload.required]);
  return changes;
}
