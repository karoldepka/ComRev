import { descriptionParts, descriptionText, nodeMention, type FindNode, type NamedNode } from './nodeMentions';
import { accessLabel, givenAccess, principalLabel, TABLES_REGISTRY } from './sharing';
import type { PendingUpload } from './fileStore';
import type { QueuedChange, RejectedChange, SentChange } from './syncClient';
import { PARENTS_FIELD, SUB_ITEMS_FIELD } from './nesting';
import type { ViewRuleScope } from './viewRules';
import { parseViewRuleField } from './viewRules';
import { parseViewSummaryField } from './viewSummaries';
import { GOOGLE_SHEET_FIELD } from './googleSheet';
import { COLUMN_OPTION_WORDS, parseColumnOptionField, parseFrozenField } from './viewColumnOptions';
import { columnOfConflictField, companionFieldName } from './cellConflict';
import { COLUMNS_SCOPE } from '../types/table';
import { problemOf, type Problem } from '../utils/problems';
import { plainText } from '../utils/richText';

/** Names the UI knows, for describing queued changes in words instead of ids. */
export type ChangeNames = {
  /** A node of the current table, if loaded. */
  node: FindNode;
  /** Label of a column of the current table, if known. */
  columnLabel: (columnId: string) => string | undefined;
  /** Name of a table, if known (its former one, when it was renamed or deleted here). */
  tableTitle: (tableId: string) => string | undefined;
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

/** Whether a value is a whole object as JSON text (a drawing's look, settings): no words to show in a sentence. */
function isObjectText(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trimStart().startsWith('{')) return false;
  try {
    return typeof JSON.parse(value) === 'object';
  } catch {
    return false;
  }
}

/** The node's name as text; undefined when it has none or is not known here. */
const nodeTitle = (names: ChangeNames, rowId: string): string | undefined =>
  plainText(names.node(rowId)?.full_name ?? '').trim() || undefined;

/** The node in a sentence that can only be text. */
const quotedNode = (node: NamedNode | undefined): string => {
  const title = plainText(node?.full_name ?? '').trim();
  return title ? quote(title) : 'a node';
};

/** Names including the node the change itself names (added or renamed in a table that is not open). */
function namesWith(change: QueuedChange, names: ChangeNames): ChangeNames {
  const data = change.data ?? {};
  const values = change.kind === 'create_row' ? (data['values'] ?? {}) as Record<string, unknown>
    : data['col_id'] === 'full_name' ? { full_name: data['value'] } : {};
  const ownId = text(data[change.kind === 'create_row' ? 'id' : 'row_id']);
  const own: NamedNode = { full_name: text(values['full_name']), classes: Array.isArray(values['classes']) ? values['classes'].map(String) : [] };
  return { ...names, node: (id) => names.node(id) ?? (id === ownId && own.full_name ? own : undefined) };
}

const isTable = (data: Record<string, unknown>): boolean => text(data['table_id']) === TABLES_REGISTRY;

/** The table or node a change is about: 'the table "Plans"', or a mention of the node. */
function changedThing(names: ChangeNames, data: Record<string, unknown>): string {
  const id = text(data['row_id']);
  if (!isTable(data)) return nodeMention(id);
  const title = names.tableTitle(id);
  return title ? `the table ${quote(title)}` : 'the table';
}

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
  ref_class_ids: 'the allowed classes',
};

/** 'Rename column Stars to "Stars (total)"', 'Change the formula of column Score'. */
function describeColumnSetting(names: ChangeNames, columnId: string, setting: string, value: unknown): string {
  const column = `column ${columnName(names, columnId)}`;
  if (setting === 'full_name') return `Rename ${column} to ${preview(value)}`;
  return `Change ${COLUMN_SETTING_WORDS[setting] ?? setting} of ${column}`;
}

/** 'Set the rule of column Stars to ">0"', 'Remove the rule of "Plan" and everything under it'. */
function describeRuleChange(names: ChangeNames, scope: ViewRuleScope, targetId: string, value: unknown): string {
  const target = scope === 'all'
    ? 'all cells'
    : `${nodeMention(targetId)}${scope === 'subtree' ? ' and everything under it' : ''}`;
  return typeof value === 'string' && value.trim() ? `Set the rule of ${target} to ${preview(value)}` : `Remove the rule of ${target}`;
}

/** A setting a table keeps in one of its cells, in words; undefined: any other cell of it. */
function describeTableSetting(names: ChangeNames, data: Record<string, unknown>): string | undefined {
  const [field, value, table] = [text(data['col_id']), data['value'], changedThing(names, data)];
  const rule = parseViewRuleField(field);
  if (rule) return describeRuleChange(names, rule.scope, rule.targetId, value);
  const option = parseColumnOptionField(field);
  if (option) return `${value ? 'Set' : 'Remove'} ${COLUMN_OPTION_WORDS[option.key]} of column ${columnName(names, option.columnId)}`;
  const frozenId = parseFrozenField(field);
  if (frozenId) return `${value ? 'Freeze' : 'Unfreeze'} column ${columnName(names, frozenId)}`;
  if (parseViewSummaryField(field)) return `Change a summary of ${table}`;
  if (field === GOOGLE_SHEET_FIELD) return value ? `Keep ${table} in a Google Sheet` : `Stop keeping ${table} in a Google Sheet`;
  if (field === 'class_ids') return `Change which classes ${table} shows`;
  if (field === 'child_class_ids') return `Change the classes of the sub-items of ${table}`;
  return undefined;
}

/** A class's rule about what may be under what (nesting.ts), in words; undefined: any other cell. */
function describeNestingRule(names: ChangeNames, classId: string, field: string): string | undefined {
  const title = names.tableTitle(classId);
  const items = `items of the class ${title ? quote(title) : nodeMention(classId)}`;
  if (field === SUB_ITEMS_FIELD) return `Change what may be under ${items}`;
  return field === PARENTS_FIELD ? `Change what ${items} may be under` : undefined;
}

/** A queued (not yet synced) change, in words and text only: 'Mark "Buy milk" complete', 'Set Notes of "Plan" to "…"'. */
export const queuedChangeText = (change: QueuedChange, names: ChangeNames): string =>
  descriptionText(describeQueuedChange(change, names), (id) => quotedNode(namesWith(change, names).node(id)));

/** The same, its nodes as mentions (see nodeMentions.ts). */
function describeQueuedChange(change: QueuedChange, names: ChangeNames): string {
  const data = change.data ?? {};
  const rowId = text(data['row_id']);
  const thing = changedThing(names, data);
  switch (change.kind) {
    case 'create_row': {
      const id = text(data['id']);
      if (isTable(data)) return `Make ${changedThing({ ...names, tableTitle: () => nodeTitle(namesWith(change, names), id) }, data)}`;
      const under = text(data['parent_id']) ? ` under ${nodeMention(text(data['parent_id']))}` : '';
      return nodeTitle(namesWith(change, names), id) ? `Add ${nodeMention(id)}${under}` : `Add a new node (no name yet)${under}`;
    }
    case 'restore_row':
      return `Restore ${thing}`;
    case 'touch_row':
      return `Opened ${thing} (when it was last touched)`;
    case 'place_row':
      return `Reorder ${thing}`;
    case 'place_relation_item': {
      const field = text(data['field_id']);
      const item = nodeMention(text(data['item_id']));
      if (field === 'parent_child') return `Put ${item} under ${nodeMention(rowId)}`;
      return `Add ${item} to ${columnName(names, field)} of ${nodeMention(rowId)}`;
    }
    case 'move_relation_item': {
      if (text(data['table_id']) === 'columns') {
        // The column tree: into a group column, or out of groups (under its class / view).
        const group = names.columnLabel(rowId);
        return `Move column ${columnName(names, text(data['item_id']))} ${group ? `into ${group}` : 'among the top-level columns'}`;
      }
      const field = text(data['field_id']);
      const item = nodeMention(text(data['item_id']));
      if (field === 'parent_child') return `Move ${item} under ${nodeMention(rowId)}`;
      return `Move ${item} to ${columnName(names, field)} of ${nodeMention(rowId)}`;
    }
    case 'remove_relation_item': {
      const field = text(data['field_id']);
      const item = nodeMention(text(data['item_id']));
      if (field === 'parent_child') return `Take ${item} out of ${nodeMention(rowId)}`;
      return `Remove ${item} from ${columnName(names, field)} of ${nodeMention(rowId)}`;
    }
    case 'set_matrix_cell':
      return `Set ${columnName(names, text(data['col_id']))} of ${nodeMention(rowId)} to ${preview(data['value'])}`;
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
      return `Delete ${thing}`;
    case 'patch_cell': {
      const columnId = text(data['col_id']);
      const value = data['value'];
      if (text(data['table_id']) === COLUMNS_SCOPE) return describeColumnSetting(names, rowId, columnId, value);
      const setting = isTable(data) ? describeTableSetting(names, data) : describeNestingRule(names, rowId, columnId);
      if (setting) return setting;
      if (columnId === 'full_name') return `Rename ${thing} to ${preview(value)}`;
      if (columnId === 'when_done') return value ? `Mark ${thing} complete` : `Mark ${thing} not complete`;
      if (columnId === 'position') return `Reorder ${thing}`;
      if (columnOfConflictField(columnId)) return `${value ? 'Reopen' : 'Settle'} ${columnName(names, columnId)} of ${thing}`;
      if (isObjectText(value)) return `Change ${columnName(names, columnId)} of ${thing}`;
      return `Set ${columnName(names, columnId)} of ${thing} to ${preview(value)}`;
    }
    case 'set_many_to_many': {
      const field = text(data['field_id']);
      const node = nodeMention(rowId);
      if (field === 'parent_child') return `Change the children of ${node}`;
      if (field === 'classes') return `Change the classes of ${node}`;
      return `Change ${columnName(names, field)} of ${node}`;
    }
    case 'add_hidden_row':
      return `Hide ${nodeMention(rowId)}`;
    case 'remove_hidden_row':
      return `Show ${nodeMention(rowId)} again`;
    case 'add_hidden_col':
      return `Hide column ${columnName(names, text(data['column_id']))}`;
    case 'remove_hidden_col':
      return `Show column ${columnName(names, text(data['column_id']))} again`;
    case 'set_node_grant': {
      const who = principalLabel(text(data['principal']));
      const given = givenAccess(data);
      return given ? `Share ${thing} with ${who} (${accessLabel(given).toLowerCase()})` : `Stop sharing ${thing} with ${who}`;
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
  const title = nodeTitle(namesWith(change, names), rowId);
  const details: (ChangeDetail | null)[] = [
    { label: 'Change', value: queuedChangeText(change, names) },
    ...(isTable(data) ? [{ label: 'Table', value: named(names.tableTitle(rowId) ?? title, rowId) }] : [
      rowId ? { label: 'Node', value: named(title, rowId) } : null,
      text(data['table_id']) ? { label: 'Table', value: text(data['table_id']) } : null,
    ]),
    columnId ? { label: 'Column', value: named(names.columnLabel(columnId), columnId) } : null,
    text(data['item_id']) ? { label: 'Item', value: named(nodeTitle(names, text(data['item_id'])), text(data['item_id'])) } : null,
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
  /** In words, its nodes as mentions (see nodeMentions.ts); `nodes` has those known here, by id. */
  description: string;
  nodes: Record<string, NamedNode>;
  /** The table it was made in (unset: none). */
  tableId?: string;
  timestamp: number;
  /** An edit of a cell: its text before and after, shown instead of only saying that it was edited. */
  edit?: TextEdit;
  /** Why it is not on the server yet, when the last try failed. */
  problem?: Problem;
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
  const ofNode = !isTable(data) && text(data['table_id']) !== COLUMNS_SCOPE;
  if (change.kind !== 'patch_cell' || !ofNode || !('base' in data) || TOLD_IN_WORDS.has(columnId) || columnOfConflictField(columnId)) return undefined;
  const before = cellText(data['base']);
  const after = cellText(data['value']);
  return before === undefined || after === undefined ? undefined : { before, after };
}

/** What was edited, when its texts are shown below it: 'Rename …', 'Edit Notes of …'. */
function describeTextEdit(change: QueuedChange, edit: TextEdit, names: ChangeNames): string {
  const columnId = text(change.data['col_id']);
  const node = nodeMention(text(change.data['row_id']));
  if (edit.before === edit.after) return `Change the formatting of ${columnId === 'full_name' ? node : `${columnName(names, columnId)} of ${node}`}`;
  if (columnId === 'full_name') return edit.before ? `Rename ${node}` : `Name ${node}`;
  return `Edit ${columnName(names, columnId)} of ${node}`;
}

/** The nodes a description mentions that are known here. */
function mentionedNodes(description: string, findNode: FindNode): Record<string, NamedNode> {
  return Object.fromEntries(descriptionParts(description).flatMap((part) => {
    const node = 'nodeId' in part ? findNode(part.nodeId) : undefined;
    return node && 'nodeId' in part ? [[part.nodeId, node]] : [];
  }));
}

/** What a listed change says, as text only (e.g. to copy it). */
export const shownChangeText = ({ description, nodes }: ShownChange): string =>
  descriptionText(description, (id) => quotedNode(nodes[id]));

function shown(change: QueuedChange, names: ChangeNames, status?: string): ShownChange {
  const edit = textEdit(change);
  const description = edit ? describeTextEdit(change, edit, names) : describeQueuedChange(change, names);
  const tableId = text(change.data?.['table_id']);
  return {
    id: change.id,
    description,
    nodes: mentionedNodes(description, namesWith(change, names).node),
    tableId: tableId === TABLES_REGISTRY ? undefined : tableId || undefined,
    timestamp: change.enqueued_at,
    edit: edit && edit.before !== edit.after ? edit : undefined,
    details: queuedChangeDetails(change, names, status),
  };
}

export const shownQueuedChange = (change: QueuedChange, names: ChangeNames): ShownChange =>
  ({ ...shown(change, names), problem: change.last_error ? problemOf(change.last_error) : undefined });

export const shownSyncedChange = ({ change, sentAt }: SentChange, names: ChangeNames): ShownChange =>
  ({ ...shown(change, names, `On the server since ${new Date(sentAt).toLocaleString()}`), timestamp: sentAt });

/** A node in the recycle bin that a refused change needs back (restored, the change applies). */
export type DeletedNode = { tableId: string; rowId: string };

/** The node whose deletion the server refused the change for ("node X was deleted…"); undefined for other refusals. */
export function deletedNodeOf(change: RejectedChange): DeletedNode | undefined {
  const rowId = /\bnode '?([A-Za-z0-9_-]+)'? was deleted\b/.exec(change.reason)?.[1];
  const tableId = text(change.data?.['table_id']);
  return rowId && tableId ? { tableId, rowId } : undefined;
}

export const shownRefusedChange = (change: RejectedChange, names: ChangeNames): ShownChange & { reason: string; deletedNode?: DeletedNode } =>
  ({ ...shown(change, names, 'Refused by the server'), timestamp: change.rejected_at, reason: readableReason(change, names), deletedNode: deletedNodeOf(change) });

/** The server's reason with the change's nodes by name, not id: 'This node was deleted…', '"Plan" does not exist'. */
function readableReason(change: RejectedChange, names: ChangeNames): string {
  const data = change.data ?? {};
  const known = namesWith(change, names);
  let reason = change.reason;
  for (const key of ['row_id', 'id', 'item_id']) {
    const id = text(data[key]);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
    const title = nodeTitle(known, id);
    const said = title ? quote(title) : key === 'item_id' ? 'the node placed' : 'this node';
    reason = reason.replace(new RegExp(`\\b(?:node|row) '?${id}'?(?: in table '[^']*')?`, 'g'), said);
  }
  // Where nodes are stored is no news to the user.
  reason = reason.replace(/ in table 'nodes'/g, '');
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}

/** A file on its way to the server. */
export function shownUpload({ ref, sourceUrl, since, attempts, problem }: PendingUpload): ShownChange {
  const tries = attempts === 0 ? 'Uploading' : `Trying again (${attempts} failed attempt${attempts === 1 ? '' : 's'} so far)`;
  return {
    id: `file:${ref.id}`,
    description: `Upload ${quote(ref.name)}`,
    nodes: {},
    timestamp: since,
    problem: problem ? problemOf(problem) : undefined,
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
