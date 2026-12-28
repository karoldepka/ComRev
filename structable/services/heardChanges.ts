import { remarkOfEvent } from './liveExtras';
import { nodeScope, TABLES_TABLE_ID } from './nodeScope';
import type { EventKind, QueuedChange, ServerEvent } from './syncClient';

const DELETED: EventKind = 1;

type Told = { kind: string; about: string; data: Record<string, unknown> };

const cell = ({ table_id, row_id, col_id }: { table_id: string; row_id: string; col_id: string }): string => `${nodeScope(table_id)}:${row_id}:${col_id}`;

function toldBy(event: ServerEvent): Told | null {
  if ('cell_value' in event) return { kind: 'patch_cell', about: `cell:${cell(event.cell_value)}`, data: event.cell_value };
  if ('matrix_cell' in event) {
    return { kind: 'set_matrix_cell', about: `cell:${cell(event.matrix_cell)}:${event.matrix_cell.instance_id}`, data: event.matrix_cell };
  }
  if ('many_to_many' in event) {
    const { data } = event.many_to_many;
    return { kind: 'set_many_to_many', about: `cell:${cell({ ...data, col_id: data.field_id })}`, data };
  }
  if ('row_created' in event) {
    const { table_id, row_id, row } = event.row_created;
    return row && { kind: 'create_row', about: `row:${nodeScope(table_id)}:${row_id}`, data: { table_id, id: row_id, row } };
  }
  if ('row_deleted' in event) {
    return { kind: 'delete_row', about: `row:${nodeScope(event.row_deleted.table_id)}:${event.row_deleted.row_id}`, data: event.row_deleted };
  }
  if ('flag' in event) return { kind: event.flag.kind === DELETED ? 'delete_flag' : 'upsert_flag', about: `flag:${event.flag.data.key}`, data: event.flag.data };
  if ('remark' in event) {
    const { kind, data } = event.remark;
    return { kind: kind === DELETED ? 'delete_remark' : 'upsert_remark', about: `remark:${data.id}`, data: remarkOfEvent(data) };
  }
  if ('hidden_row' in event) {
    const { kind, data } = event.hidden_row;
    return { kind: kind === DELETED ? 'remove_hidden_row' : 'add_hidden_row', about: `hidden_row:${data.row_id}`, data };
  }
  if ('hidden_col' in event) {
    const { kind, data } = event.hidden_col;
    return { kind: kind === DELETED ? 'remove_hidden_col' : 'add_hidden_col', about: `hidden_col:${data.column_id}`, data };
  }
  return null;
}

/**
 * What an event from the server changes, as the change that made it: laid over a read that was asked for before the event
 * came, as this device's own changes are (queuedOverlay.ts). Without it such an answer, older than the event, would take
 * the change away from the screen again. Null: nothing of the kind, or it is read again anyway (columns, classes, and
 * which tables there are).
 */
export function changeHeard(event: ServerEvent): QueuedChange | null {
  const told = toldBy(event);
  if (!told || ((told.kind === 'create_row' || told.kind === 'delete_row') && told.data['table_id'] === TABLES_TABLE_ID)) return null;
  return {
    id: `heard:${event.operation_id ?? ''}:${event.operation_part ?? 0}:${told.about}`,
    operation_id: event.operation_id,
    target: told.about,
    description: '',
    enqueued_at: Date.now(),
    kind: told.kind,
    data: told.data,
  };
}
