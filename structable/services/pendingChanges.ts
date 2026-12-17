import { principalLabel, TABLES_REGISTRY } from './sharing';
import type { PendingUpload } from './fileStore';
import type { QueuedChange, RejectedChange, SentChange } from './syncClient';
import type { RuleScope } from './validation';
import { parseViewRuleField } from './viewRules';
import { columnOfConflictField, companionFieldName } from './cellConflict';
import { COLUMNS_SCOPE } from '../types/table';
import { plainText } from '../utils/richText';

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

const columnName = (names: ChangeNames, columnId: string): string =>
  companionFieldName(columnId, (id) => columnName(names, id)) ?? names.columnLabel(columnId) ?? columnId;

/** What a column's setting is called in a sentence ("the formula of column Stars"). */
const COLUMN_SETTING_WORDS: Record<string, string> = {
  expression: 'the formula',
  description: 'the description',
  types: 'the type',
  data_types: 'the kind of data',
  source_path: 'the source',
  is_group: 'whether it is a group',
};

/** 'Rename column Stars to "Stars (total)"', 'Change the formula of column Score'. */
function describeColumnSetting(names: ChangeNames, columnId: string, setting: string, value: unknown): string {
  const column = `column ${columnName(names, columnId)}`;
  if (setting === 'full_name') return `Rename ${column} to ${preview(value)}`;
  return `Change ${COLUMN_SETTING_WORDS[setting] ?? setting} of ${column}`;
}

/** 'Set the rule of column Stars to ">0"', 'Remove the rule of "Plan" and everything under it'. */
function describeRuleChange(names: ChangeNames, scope: RuleScope, targetId: string, value: unknown): string {
  const target = scope === 'column'
    ? `column ${columnName(names, targetId)}`
    : `${nodeName(names, targetId)}${scope === 'subtree' ? ' and everything under it' : ''}`;
  return typeof value === 'string' && value.trim() ? `Set the rule of ${target} to ${preview(value)}` : `Remove the rule of ${target}`;
}

/** A queued (not yet synced) change, in words: 'Mark "Buy milk" complete', 'Edit Notes of "Plan"'. */
export function describeQueuedChange(change: QueuedChange, names: ChangeNames): string {
  const data = change.data ?? {};
  const rowId = text(data['row_id']);
  switch (change.kind) {
    case 'create_row': {
      const values = (data['values'] ?? {}) as Record<string, unknown>;
      // A node made empty and named afterwards: its name now.
      const title = text(values['full_name']) || names.rowTitle(text(data['id'])) || '';
      return title ? `Add ${quote(title)}` : 'Add a new node (no name yet)';
    }
    case 'restore_row':
      return `Restore ${nodeName(names, rowId)}`;
    case 'place_row':
      return `Reorder ${nodeName(names, rowId)}`;
    case 'place_relation_item': {
      const field = text(data['field_id']);
      const item = nodeName(names, text(data['item_id']));
      if (field === 'parent_child') return `Put ${item} under ${nodeName(names, rowId)}`;
      return `Add ${item} to ${columnName(names, field)} of ${nodeName(names, rowId)}`;
    }
    case 'move_relation_item': {
      if (text(data['table_id']) === 'columns') {
        // The column tree: into a group column, or out of groups (under its class / view).
        const group = names.columnLabel(rowId);
        return `Move column ${columnName(names, text(data['item_id']))} ${group ? `into ${group}` : 'among the top-level columns'}`;
      }
      const field = text(data['field_id']);
      const item = nodeName(names, text(data['item_id']));
      if (field === 'parent_child') return `Move ${item} under ${nodeName(names, rowId)}`;
      return `Move ${item} to ${columnName(names, field)} of ${nodeName(names, rowId)}`;
    }
    case 'remove_relation_item': {
      const field = text(data['field_id']);
      const item = nodeName(names, text(data['item_id']));
      if (field === 'parent_child') return `Take ${item} out of ${nodeName(names, rowId)}`;
      return `Remove ${item} from ${columnName(names, field)} of ${nodeName(names, rowId)}`;
    }
    case 'set_matrix_cell':
      return `Set ${columnName(names, text(data['col_id']))} of ${nodeName(names, rowId)} to ${preview(data['value'])}`;
    case 'upsert_remark': {
      const kind = text(data['kind']) === 'comment' ? 'comment' : 'note';
      const body = text(data['body']);
      return body ? `Save ${kind} ${quote(body)}` : `Save ${kind}`;
    }
    case 'delete_remark':
      return 'Delete a note or comment';
    case 'upsert_flag':
      return 'Flag a cell';
    case 'delete_flag':
      return 'Remove a flag';
    case 'create_custom_col': {
      const title = text(data['title']);
      return title ? `Add column ${quote(title)}` : 'Add a column';
    }
    case 'delete_custom_col':
      return `Delete column ${columnName(names, text(data['id']))}`;
    case 'create_row_class':
      return text(data['name']) ? `Create class ${quote(text(data['name']))}` : 'Create a class';
    case 'delete_row_class':
      return 'Delete a class';
    case 'delete_row':
      return `Delete ${nodeName(names, rowId)}`;
    case 'patch_cell': {
      const columnId = text(data['col_id']);
      const value = data['value'];
      const node = nodeName(names, rowId);
      if (text(data['table_id']) === COLUMNS_SCOPE) return describeColumnSetting(names, rowId, columnId, value);
      const rule = text(data['table_id']) === TABLES_REGISTRY ? parseViewRuleField(columnId) : undefined;
      if (rule) return describeRuleChange(names, rule.scope, rule.targetId, value);
      if (columnId === 'full_name') return `Rename ${node} to ${preview(value)}`;
      if (columnId === 'when_done') return value ? `Mark ${node} complete` : `Mark ${node} not complete`;
      if (columnId === 'position') return `Reorder ${node}`;
      if (columnOfConflictField(columnId)) return `${value ? 'Reopen' : 'Settle'} ${columnName(names, columnId)} of ${node}`;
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

/** One line of a change's full details: a label and its whole value (nothing shortened). */
export type ChangeDetail = { label: string; value: string };

/** A value in full: text as is, anything else as indented JSON. */
function fullValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'empty';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/** Where sending a change stands: being sent, or waiting (after how many failed attempts). */
function sendStatus(change: QueuedChange): string {
  const failed = change.retries ?? 0;
  const attempts = failed === 0 ? '' : ` (${failed} failed attempt${failed === 1 ? '' : 's'} so far)`;
  if (change.sending) return `Sending now${attempts}`;
  return failed === 0 ? 'Waiting to be sent' : `Waiting to try again${attempts}`;
}

/** A name with its id after it, or just the id when no name is known. */
const named = (name: string | undefined, id: string) => (name ? `${name} (${id})` : id);

/**
 * Everything known about a queued or refused change, for the sync panel: what it touches (names and ids),
 * its new value in full, when it was made, how sending it went, and the raw data as sent.
 */
export function queuedChangeDetails(change: QueuedChange, names: ChangeNames, status = sendStatus(change)): ChangeDetail[] {
  const data = change.data ?? {};
  const rowId = text(data['row_id']) || (change.kind === 'create_row' ? text(data['id']) : '');
  const columnId = text(data['col_id']) || text(data['field_id']) || text(data['column_id']);
  const details: (ChangeDetail | null)[] = [
    { label: 'Change', value: describeQueuedChange(change, names) },
    rowId ? { label: 'Node', value: named(names.rowTitle(rowId), rowId) } : null,
    text(data['table_id']) ? { label: 'Table', value: text(data['table_id']) } : null,
    columnId ? { label: 'Column', value: named(names.columnLabel(columnId), columnId) } : null,
    text(data['item_id']) ? { label: 'Item', value: named(names.rowTitle(text(data['item_id'])), text(data['item_id'])) } : null,
    'base' in data ? { label: 'Before', value: fullValue(data['base']) } : null,
    'value' in data ? { label: 'base' in data ? 'After' : 'New value', value: fullValue(data['value']) } : null,
    'item_ids' in data ? { label: 'Items', value: fullValue(data['item_ids']) } : null,
    change.enqueued_at ? { label: 'Made', value: new Date(change.enqueued_at).toLocaleString() } : null,
    { label: 'Status', value: status },
    change.last_error ? { label: 'Last error', value: change.last_error } : null,
    { label: 'Kind', value: change.kind },
    { label: 'Change id', value: change.id },
    { label: 'Data', value: JSON.stringify(data, null, 2) },
  ];
  return details.filter((detail): detail is ChangeDetail => detail !== null);
}

/** A cell's text before and after an edit (as read, without formatting). */
export type TextEdit = { before: string; after: string };

/** A change as the sync panel lists it. */
export type ShownChange = {
  id: string;
  description: string;
  timestamp: number;
  /** An edit of a cell: its text before and after, shown instead of only saying that it was edited. */
  edit?: TextEdit;
  /** Why it is not on the server yet, when the last try failed. */
  problem?: string;
  details?: ChangeDetail[];
};

/** What a cell reads as; undefined for values that are not a text, number or yes / no (lists, files…). */
function cellText(value: unknown): string | undefined {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return plainText(value).trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return undefined;
}

/** Fields an edit of which is better told in words ("Mark … complete", "Reorder …"). */
const TOLD_IN_WORDS = new Set(['when_done', 'position']);

/** The texts of a cell's edit; undefined when the change is no such edit, or what was there before is not known. */
export function textEdit(change: QueuedChange): TextEdit | undefined {
  const data = change.data ?? {};
  const columnId = text(data['col_id']);
  const ofNode = ![COLUMNS_SCOPE, TABLES_REGISTRY].includes(text(data['table_id']));
  if (change.kind !== 'patch_cell' || !ofNode || !('base' in data) || TOLD_IN_WORDS.has(columnId) || columnOfConflictField(columnId)) return undefined;
  const before = cellText(data['base']);
  const after = cellText(data['value']);
  return before === undefined || after === undefined ? undefined : { before, after };
}

/** What was edited, when its texts are shown below it: 'Rename', 'Edit Notes of "Plan"'. */
function describeTextEdit(change: QueuedChange, edit: TextEdit, names: ChangeNames): string {
  const columnId = text(change.data['col_id']);
  const node = nodeName(names, text(change.data['row_id']));
  if (edit.before === edit.after) return `Change the formatting of ${columnId === 'full_name' ? node : `${columnName(names, columnId)} of ${node}`}`;
  if (columnId === 'full_name') return edit.before ? 'Rename' : 'Name a new node';
  return `Edit ${columnName(names, columnId)} of ${node}`;
}

function shown(change: QueuedChange, names: ChangeNames, status?: string): ShownChange {
  const edit = textEdit(change);
  return {
    id: change.id,
    description: edit ? describeTextEdit(change, edit, names) : describeQueuedChange(change, names),
    timestamp: change.enqueued_at,
    edit: edit && edit.before !== edit.after ? edit : undefined,
    details: queuedChangeDetails(change, names, status),
  };
}

export const shownQueuedChange = (change: QueuedChange, names: ChangeNames): ShownChange =>
  ({ ...shown(change, names), problem: change.last_error ?? undefined });

export const shownSyncedChange = ({ change, sentAt }: SentChange, names: ChangeNames): ShownChange =>
  ({ ...shown(change, names, `On the server since ${new Date(sentAt).toLocaleString()}`), timestamp: sentAt });

export const shownRefusedChange = (change: RejectedChange, names: ChangeNames): ShownChange & { reason: string } =>
  ({ ...shown(change, names, 'Refused by the server'), timestamp: change.rejected_at, reason: change.reason });

/** A file on its way to the server. */
export function shownUpload({ ref, sourceUrl, since, attempts, problem }: PendingUpload): ShownChange {
  const tries = attempts === 0 ? 'Uploading' : `Trying again (${attempts} failed attempt${attempts === 1 ? '' : 's'} so far)`;
  return {
    id: `file:${ref.id}`,
    description: `Upload ${quote(ref.name)}`,
    timestamp: since,
    problem,
    details: [
      { label: 'File', value: ref.name },
      { label: 'Kind', value: ref.mime_type },
      ...(ref.size_bytes ? [{ label: 'Size', value: `${ref.size_bytes.toLocaleString()} bytes` }] : []),
      ...(sourceUrl ? [{ label: 'Copied from', value: sourceUrl }] : []),
      { label: 'Status', value: tries },
      ...(problem ? [{ label: 'Last error', value: problem }] : []),
      { label: 'File id', value: ref.id },
    ],
  };
}
