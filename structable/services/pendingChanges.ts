import { principalLabel, TABLES_REGISTRY } from './sharing';
import type { QueuedChange } from './syncClient';

/** Names the UI knows, for describing queued changes in words instead of ids. */
export type ChangeNames = {
  /** Title of a row of the current table, if loaded. */
  rowTitle: (rowId: string) => string | undefined;
  /** Label of a column of the current table, if known. */
  columnLabel: (columnId: string) => string | undefined;
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function quote(value: string, max = 40): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  return `"${compact.length > max ? `${compact.slice(0, max - 1)}…` : compact}"`;
}

/** Short preview of a cell value ("empty" for nothing). */
function preview(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'empty';
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? '' : 's'}`;
  return quote(JSON.stringify(value));
}

const nodeName = (names: ChangeNames, rowId: string) => {
  const title = names.rowTitle(rowId);
  return title ? quote(title) : 'a node';
};

const columnName = (names: ChangeNames, columnId: string) => names.columnLabel(columnId) ?? columnId;

/** A queued (not yet synced) change, in words: 'Mark "Buy milk" complete', 'Edit Notes of "Plan"'. */
export function describeQueuedChange(change: QueuedChange, names: ChangeNames): string {
  const data = change.data ?? {};
  const rowId = text(data['row_id']);
  switch (change.kind) {
    case 'create_row': {
      const values = (data['values'] ?? {}) as Record<string, unknown>;
      const title = text(values['full_name']);
      return title ? `Add ${quote(title)}` : 'Add a node';
    }
    case 'delete_row':
      return `Delete ${nodeName(names, rowId)}`;
    case 'patch_cell': {
      const columnId = text(data['col_id']);
      const value = data['value'];
      const node = nodeName(names, rowId);
      if (columnId === 'full_name') return `Rename ${node} to ${preview(value)}`;
      if (columnId === 'when_done') return value ? `Mark ${node} complete` : `Mark ${node} not complete`;
      if (columnId === 'position') return `Reorder ${node}`;
      return `Set ${columnName(names, columnId)} of ${node} to ${preview(value)}`;
    }
    case 'set_many_to_many': {
      const field = text(data['field_id']);
      const node = nodeName(names, rowId);
      if (field === 'parent_child') return `Change the children of ${node}`;
      if (field === 'classes') return `Change the classes of ${node}`;
      return `Change ${columnName(names, field)} of ${node}`;
    }
    case 'add_hidden_row':
      return `Hide ${nodeName(names, rowId)}`;
    case 'remove_hidden_row':
      return `Show ${nodeName(names, rowId)} again`;
    case 'add_hidden_col':
      return `Hide column ${columnName(names, text(data['column_id']))}`;
    case 'remove_hidden_col':
      return `Show column ${columnName(names, text(data['column_id']))} again`;
    case 'set_node_grant': {
      const who = principalLabel(text(data['principal']));
      const level = text(data['level']);
      const node = text(data['table_id']) === TABLES_REGISTRY ? 'the table' : nodeName(names, rowId);
      return level ? `Share ${node} with ${who} (${level})` : `Stop sharing ${node} with ${who}`;
    }
    default:
      return change.description;
  }
}
