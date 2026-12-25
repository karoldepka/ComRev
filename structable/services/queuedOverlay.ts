import type { ApiCustomColumn, ApiFlag, ApiHiddenColumn, ApiHiddenRow, ApiRemark, ApiTable, ColumnSetting, DataRow, PagedResponse, ViewOptions } from '../types/table';
import { COLUMN_SETTING_FIELDS, COLUMNS_SCOPE, PARENT_CHILD_FIELD, withColumnOwner, withColumnSetting } from '../types/table';
import { parseViewRuleField, withViewRule } from './viewRules';
import { parseViewSummaryField, withViewSummary } from './viewSummaries';
import { parseColumnOptionField, withColumnOption } from './viewColumnOptions';
import { givenAccess, withDirectGrant, type NodeSharing } from './sharing';
import { nodeScope } from './nodeScope';
import { moveRowInList, POSITION_FIELD } from './rowOrder';
import { laterTime, WHEN_LAST_TOUCHED } from './lastTouched';
import type { QueuedChange, ServerEvent } from './syncClient';

/**
 * Reads + the device's queued (not yet synced) changes. A queued change is newer than anything the server
 * or the offline copy knows, so every read shows it: after a reload (online or offline) nothing the user did
 * seems to have vanished while it waits to sync. Applying a change the server already has is harmless
 * (each one sets a value or places an item, so applying it twice gives the same result).
 */

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const idOf = (row: DataRow) => String(row['id'] ?? '');
/** Whether a change or event in one view is about nodes `tableId` may show too (nodes are shared by all views). */
const inScopeOf = (changedTableId: unknown, tableId: string) => nodeScope(text(changedTableId)) === nodeScope(tableId);
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

/** Paging params: any other one (search, filters, the bin) narrows the rows, so new rows are not added to it. */
const PLAIN_PAGE_PARAMS = new Set(['page', 'per_page', 'sort']);

function placeItem(list: string[], itemId: string, afterId: string, beforeId: string): string[] {
  const rest = list.filter((id) => id !== itemId);
  const after = afterId ? rest.indexOf(afterId) : -1;
  if (after >= 0) return [...rest.slice(0, after + 1), itemId, ...rest.slice(after + 1)];
  const before = beforeId ? rest.indexOf(beforeId) : -1;
  if (before >= 0) return [...rest.slice(0, before), itemId, ...rest.slice(before)];
  return afterId ? [...rest, itemId] : [itemId, ...rest]; // as the server: no neighbour found = first, unless it came after one
}

/** The node a queued creation makes its node under ('': none, or no creation). */
const parentOfNew = (change: QueuedChange): string => (change.kind === 'create_row' ? text(change.data['parent_id']) : '');

/** One queued change applied to one row (the row is returned unchanged when the change is about another row). */
function applyToRow(row: DataRow, change: QueuedChange): DataRow {
  const data = change.data ?? {};
  if (change.kind === 'create_row') {
    if (parentOfNew(change) !== idOf(row)) return row;
    return { ...row, [PARENT_CHILD_FIELD]: placeItem(listOf(row[PARENT_CHILD_FIELD]), text(data['id']), text(data['after_id']), text(data['before_id'])) };
  }
  if (change.kind === 'move_relation_item' && text(data['from_row_id']) === idOf(row)) {
    // Moved out of this row (and into data.row_id, handled below as a place).
    const field = text(data['field_id']);
    return { ...row, [field]: listOf(row[field]).filter((id) => id !== text(data['item_id'])) };
  }
  if (text(data['row_id']) !== idOf(row)) return row;
  switch (change.kind) {
    case 'patch_cell':
      return { ...row, [text(data['col_id'])]: data['value'] };
    case 'set_matrix_cell': {
      const columnId = text(data['col_id']);
      const previous = row[columnId];
      const values = { ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous as Record<string, unknown> : {}) };
      if (data['value'] == null) delete values[text(data['instance_id'])];
      else values[text(data['instance_id'])] = data['value'];
      return { ...row, [columnId]: values };
    }
    case 'set_many_to_many':
      return { ...row, [text(data['field_id'])]: listOf(data['item_ids']) };
    case 'place_relation_item':
    case 'move_relation_item': {
      const field = text(data['field_id']);
      return { ...row, [field]: placeItem(listOf(row[field]), text(data['item_id']), text(data['after_id']), text(data['before_id'])) };
    }
    case 'remove_relation_item': {
      const field = text(data['field_id']);
      return { ...row, [field]: listOf(row[field]).filter((id) => id !== text(data['item_id'])) };
    }
    case 'touch_row':
      return { ...row, [WHEN_LAST_TOUCHED]: laterTime(row[WHEN_LAST_TOUCHED], data['when']) };
    default:
      return row;
  }
}

/**
 * Whether a server event sets a cell to a value older than this device's queued edit of that cell (by edit clock).
 * Such a value is our own previous edit coming back (or another device's older one): the queued edit wins.
 */
export function olderThanQueued(event: ServerEvent, queue: QueuedChange[]): boolean {
  const cell = 'cell_value' in event ? { ...event.cell_value, kind: 'patch_cell', instance_id: undefined }
    : 'matrix_cell' in event ? { ...event.matrix_cell, kind: 'set_matrix_cell' }
    : null;
  if (!cell) return false;
  const clock = cell.hlc ?? '';
  return queue.some((change) => change.kind === cell.kind
    && inScopeOf(change.data?.['table_id'], cell.table_id)
    && text(change.data?.['row_id']) === cell.row_id
    && text(change.data?.['col_id']) === cell.col_id
    && (cell.instance_id === undefined || text(change.data?.['instance_id']) === cell.instance_id)
    && (change.hlc ?? '') > clock);
}

const RELATION_CHANGE_KINDS = new Set(['set_many_to_many', 'place_relation_item', 'move_relation_item', 'remove_relation_item']);

/**
 * Whether a server event sets a relation list (e.g. a node's children) that one of `changes` edits: the list on
 * screen already has that change (and those after it), so the event is our own earlier state coming back.
 */
export function relationEditedBy(event: ServerEvent, changes: QueuedChange[]): boolean {
  if (!('many_to_many' in event)) return false;
  const { table_id: tableId, row_id: rowId, field_id: fieldId } = event.many_to_many.data;
  const editsList = (change: QueuedChange) => RELATION_CHANGE_KINDS.has(change.kind)
    && text(change.data?.['field_id']) === fieldId
    && (text(change.data?.['row_id']) === rowId || text(change.data?.['from_row_id']) === rowId);
  const makesChild = (change: QueuedChange) => fieldId === PARENT_CHILD_FIELD && parentOfNew(change) === rowId;
  return changes.some((change) => inScopeOf(change.data?.['table_id'], tableId) && (editsList(change) || makesChild(change)));
}

/**
 * Whether a server event says a node is there (or gone) that the last of `changes` about it deleted (or restored)
 * since: our own earlier step coming back, e.g. the creation of a node deleted right after it was made. Showing it
 * would bring the node back for a moment.
 */
export function existenceEditedBy(event: ServerEvent, changes: QueuedChange[]): boolean {
  const created = 'row_created' in event;
  const row = 'row_created' in event ? event.row_created : 'row_deleted' in event ? event.row_deleted : null;
  if (!row) return false;
  const last = changes.filter((change) => (change.kind === 'delete_row' || change.kind === 'restore_row')
    && inScopeOf(change.data?.['table_id'], row.table_id)
    && text(change.data?.['row_id']) === row.row_id).at(-1);
  return last?.kind === (created ? 'delete_row' : 'restore_row');
}

/**
 * Whether a server event is this device's own earlier state coming back after a newer change of the same thing, one
 * of `changes`: those sent just now (the event stream lags the replies), then those still queued. Showing it would
 * undo the newer change on screen, e.g. quick toggles of a checkbox, the echo of the one before arriving after the
 * next one was already answered (it showed the older value, and kept it); an indent then an outdent at once; a node
 * made and deleted at once.
 */
export function supersededByOwnChanges(event: ServerEvent, changes: QueuedChange[]): boolean {
  return olderThanQueued(event, changes) || relationEditedBy(event, changes) || existenceEditedBy(event, changes);
}

/** A row created on this device and not yet synced, as a read would return it. */
function createdRow(change: QueuedChange): DataRow {
  const values = (change.data['values'] ?? {}) as Record<string, unknown>;
  const whenCreated = values['when_created'] ?? new Date(change.enqueued_at).toISOString();
  // As the server starts it: last touched when it was made.
  return { classes: [], parent_child: [], ...values, id: text(change.data['id']), when_created: whenCreated, [WHEN_LAST_TOUCHED]: values[WHEN_LAST_TOUCHED] ?? whenCreated };
}

/** Whether the deletion was undone by a later one of `changes`. */
const restoredAfter = (deletion: QueuedChange, changes: QueuedChange[]) => changes.slice(changes.indexOf(deletion) + 1)
  .some((change) => change.kind === 'restore_row' && change.data['row_id'] === deletion.data['row_id']);

/** A page of a table's rows with this device's queued row changes applied, in queue order. */
export function overlayRows(page: PagedResponse, tableId: string, params: URLSearchParams, queue: QueuedChange[]): PagedResponse {
  // Cells, lists and deletions are the node's, whichever view they were made in; new rows and places are the view's
  // (a row made under a node is in the list of its children everywhere).
  const isViews = (change: QueuedChange) => change.kind === 'place_row' || (change.kind === 'create_row' && !parentOfNew(change));
  const changes = queue.filter((change) => (isViews(change) ? text(change.data?.['table_id']) === tableId : inScopeOf(change.data?.['table_id'], tableId)));
  if (changes.length === 0) return page;
  const deletedOnly = params.get('deleted') === 'only';
  let rows = page.data;
  let total = page.total;
  const plainPage = [...params.keys()].every((key) => PLAIN_PAGE_PARAMS.has(key));
  const isLastPage = page.page * page.per_page >= page.total;
  const manualOrder = (params.get('sort') ?? '').split(':')[0] === POSITION_FIELD;
  for (const change of changes) {
    if (change.kind === 'place_row') {
      // A top-level reorder: the server computes the row's key; in manual order the page shows the new place.
      if (manualOrder) rows = moveRowInList(rows, text(change.data['row_id']), text(change.data['after_id']), text(change.data['before_id']));
      continue;
    }
    if (change.kind === 'create_row') {
      const rowId = text(change.data['id']);
      if (parentOfNew(change)) rows = rows.map((row) => applyToRow(row, change));
      const isShownHere = text(change.data['table_id']) === tableId && !deletedOnly && plainPage;
      if (!isShownHere || rows.some((row) => idOf(row) === rowId)) continue;
      total += 1;
      if (isLastPage) rows = [...rows, createdRow(change)];
    } else if (change.kind === 'delete_row') {
      const rowId = text(change.data['row_id']);
      if (deletedOnly || restoredAfter(change, changes) || !rows.some((row) => idOf(row) === rowId)) continue;
      rows = rows.filter((row) => idOf(row) !== rowId);
      total -= 1;
    } else {
      rows = rows.map((row) => applyToRow(row, change));
    }
  }
  return { ...page, data: rows, total: Math.max(total, rows.length) };
}

/** A column created on this device and not yet in a read, as the read would return it: with its place in the column tree. */
function createdColumn(data: Record<string, unknown>): ApiCustomColumn {
  const column = data as unknown as ApiCustomColumn;
  const ownerId = text(data['table_id']);
  return {
    ...column, id: text(data['id']), title: text(data['title']) || null, tree_parent_id: column.parent_ids?.at(-1) ?? ownerId, owner_ids: [ownerId],
  };
}

/** Each column once (the first copy): a list saved by an older server may hold one twice (a moved built-in column). */
function distinctColumns(columns: ApiCustomColumn[], tableId: string): ApiCustomColumn[] {
  const seen = new Set<string>();
  const distinct = columns.filter((column) => !seen.has(column.id) && Boolean(seen.add(column.id)));
  if (distinct.length === columns.length) return columns; // the same list: callers compare it by reference
  console.warn(`[columns] ${tableId}: ${columns.length - distinct.length} column(s) listed twice; showing each once`);
  return distinct;
}

/** A table's columns with queued column creations / deletions / moves / setting edits applied. */
export function overlayColumns(columns: ApiCustomColumn[], tableId: string, queue: QueuedChange[]): ApiCustomColumn[] {
  let result = distinctColumns(columns, tableId);
  for (const change of queue) {
    const data = change.data ?? {};
    const forThisTable = text(data['table_id']) === tableId || text(data['view_id']) === tableId;
    if (change.kind === 'create_custom_col' && forThisTable && !result.some((column) => column.id === data['id'])) {
      result = [...result, createdColumn(data)];
    } else if (change.kind === 'delete_custom_col') {
      result = result.filter((column) => column.id !== data['id']);
    } else if (change.kind === 'move_relation_item' && text(data['table_id']) === COLUMNS_SCOPE && text(data['field_id']) === 'parent_child') {
      // A column moved in the column tree: into a group column, or back under its class / view (no group).
      const columnId = text(data['item_id']);
      const to = text(data['row_id']);
      const intoGroup = result.some((column) => column.id === to);
      result = result.map((column) => (column.id === columnId ? { ...column, parent_ids: intoGroup ? [to] : [], tree_parent_id: to } : column));
    } else if ((change.kind === 'place_relation_item' || change.kind === 'remove_relation_item') && text(data['table_id']) === COLUMNS_SCOPE && text(data['field_id']) === 'parent_child') {
      // An attribute given to one more class, or taken from it again.
      result = withColumnOwner(result, text(data['item_id']), text(data['row_id']), change.kind === 'place_relation_item');
    } else if (change.kind === 'patch_cell' && text(data['table_id']) === COLUMNS_SCOPE && text(data['col_id']) in COLUMN_SETTING_FIELDS) {
      // A column's setting, written as its cell.
      const setting = text(data['col_id']) as ColumnSetting;
      result = result.map((column) => (column.id === data['row_id'] ? withColumnSetting(column, setting, data['value']) : column));
    }
  }
  return result;
}

export function overlayHiddenColumns(hidden: ApiHiddenColumn[], queue: QueuedChange[]): ApiHiddenColumn[] {
  let result = hidden;
  for (const change of queue) {
    const columnId = text(change.data?.['column_id']);
    if (change.kind === 'add_hidden_col' && !result.some((entry) => entry.column_id === columnId)) {
      result = [...result, { id: text(change.data['id']), column_id: columnId }];
    } else if (change.kind === 'remove_hidden_col') {
      result = result.filter((entry) => entry.column_id !== columnId);
    }
  }
  return result;
}

export function overlayHiddenRows(hidden: ApiHiddenRow[], queue: QueuedChange[]): ApiHiddenRow[] {
  let result = hidden;
  for (const change of queue) {
    const rowId = text(change.data?.['row_id']);
    if (change.kind === 'add_hidden_row' && !result.some((entry) => entry.row_id === rowId)) {
      result = [...result, { id: text(change.data['id']), row_id: rowId }];
    } else if (change.kind === 'remove_hidden_row') {
      result = result.filter((entry) => entry.row_id !== rowId);
    }
  }
  return result;
}

export function overlayRemarks(remarks: ApiRemark[], queue: QueuedChange[]): ApiRemark[] {
  let result = remarks;
  for (const change of queue) {
    const data = change.data ?? {};
    const id = text(data['id']);
    if (change.kind === 'upsert_remark') {
      const previous = result.find((remark) => remark.id === id);
      const remark: ApiRemark = {
        body: '',
        kind: 'note',
        resolved_at: null,
        is_private: false,
        user_ids_can_read: [],
        targets: [],
        ...previous,
        ...(data as Partial<ApiRemark>),
        id,
      };
      result = previous ? result.map((candidate) => (candidate.id === id ? remark : candidate)) : [...result, remark];
    } else if (change.kind === 'delete_remark') {
      result = result.filter((remark) => remark.id !== id);
    }
  }
  return result;
}

/** A view's options with one queued view-option cell applied; undefined when the cell is not a view option. */
function withViewOption(options: ViewOptions, colId: string, value: unknown): ViewOptions | undefined {
  if (colId === 'child_class_ids') return { ...options, child_class_ids: Array.isArray(value) ? listOf(value) : undefined };
  const summary = parseViewSummaryField(colId);
  if (summary) return withViewSummary(options, summary.summaryId, summary.part, typeof value === 'string' ? value : null);
  const columnOption = parseColumnOptionField(colId);
  if (columnOption) return withColumnOption(options, columnOption.key, columnOption.columnId, typeof value === 'string' ? value : null);
  const rule = parseViewRuleField(colId);
  return rule && withViewRule(options, rule.scope, rule.targetId, typeof value === 'string' ? value : null);
}

/** A table created on this device (sent directly, not queued): read copies list it from the moment it is sent. */
export const CREATE_TABLE_KIND = 'create_table';

/** Tables (views) with this device's queued view-option changes applied (child classes, validation rules, summaries). */
export function overlayTables(tables: ApiTable[], queue: QueuedChange[]): ApiTable[] {
  let result = tables;
  for (const change of queue) {
    const data = change.data ?? {};
    // A table being created (or created after this copy was read): listed already, so its page shows its name.
    if (change.kind === CREATE_TABLE_KIND) {
      const id = text(data['id']);
      if (id && !result.some((table) => table.id === id)) {
        result = [...result, { id, title: text(data['title']), tagline: (data['tagline'] as string | null | undefined) ?? null, description: (data['description'] as string | null | undefined) ?? null }];
      }
      continue;
    }
    if (change.kind !== 'patch_cell' || text(data['table_id']) !== 'tables') continue;
    const viewId = text(data['row_id']);
    result = result.map((table) => {
      if (table.id !== viewId) return table;
      if (text(data['col_id']) === 'class_ids') return Array.isArray(data['value']) ? { ...table, class_ids: listOf(data['value']) } : table;
      const options = withViewOption(table.view_options ?? {}, text(data['col_id']), data['value']);
      return options ? { ...table, view_options: options } : table;
    });
  }
  return result;
}

export function overlayFlags(flags: ApiFlag[], queue: QueuedChange[]): ApiFlag[] {
  let result = flags;
  for (const change of queue) {
    const key = text(change.data?.['key']);
    if (change.kind === 'upsert_flag') {
      result = [...result.filter((flag) => flag.key !== key), { id: text(change.data['id']), key, color: text(change.data['color']) }];
    } else if (change.kind === 'delete_flag') {
      result = result.filter((flag) => flag.key !== key);
    }
  }
  return result;
}

/** Who has access to a node, with this device's queued grant changes for that node applied in order. */
export function overlayGrants(sharing: NodeSharing, tableId: string, rowId: string, queue: QueuedChange[]): NodeSharing {
  let grants = sharing.grants;
  for (const change of queue) {
    const data = change.data ?? {};
    if (change.kind !== 'set_node_grant' || text(data['table_id']) !== tableId || text(data['row_id']) !== rowId) continue;
    grants = withDirectGrant(grants, tableId, rowId, text(data['principal']), givenAccess(data));
  }
  return { ...sharing, grants };
}
