// The list of tables (views), brought up to date with changes: those this device made and the server's answer does not
// have yet, and those the server tells of live. A table is a row of the table of tables; its settings are its cells.

import type { ApiTable, DataRow, PagedResponse, ViewOptions } from '../types/table';
import { GOOGLE_SHEET_FIELD, sheetLinkOf } from './googleSheet';
import { pageRowsLocally } from './localRowQuery';
import { TABLES_TABLE_ID } from './nodeScope';
import { listOf, restoredAfter, text } from './queuedOverlay';
import type { QueuedChange, ServerEvent } from './syncClient';
import { parseViewRuleField, withViewRule } from './viewRules';
import { parseViewSummaryField, withViewSummary } from './viewSummaries';
import { parseColumnOptionField, withColumnOption } from './viewColumnOptions';

/** REST path of the list (also the key of its offline copy). */
export const TABLES_PATH = '/tables';

const rowOfTable = ({ id, title, tagline, description }: ApiTable): DataRow =>
  ({ id, full_name: title, tagline, description, classes: [TABLES_TABLE_ID], parent_child: [] });

/** The list as rows of the table of tables, as far as it tells (their dates, say, only the server does). */
export const pageOfTables = (tables: ApiTable[], params: URLSearchParams): PagedResponse => pageRowsLocally(tables.map(rowOfTable), params);

/** A view's options with one view-option cell applied; undefined when the cell is not a view option. */
function withViewOption(options: ViewOptions, colId: string, value: unknown): ViewOptions | undefined {
  if (colId === 'child_class_ids') return { ...options, child_class_ids: Array.isArray(value) ? listOf(value) : undefined };
  if (colId === GOOGLE_SHEET_FIELD) return { ...options, google_sheet: sheetLinkOf(value) };
  const summary = parseViewSummaryField(colId);
  if (summary) return withViewSummary(options, summary.summaryId, summary.part, typeof value === 'string' ? value : null);
  const columnOption = parseColumnOptionField(colId);
  if (columnOption) return withColumnOption(options, columnOption.key, columnOption.columnId, typeof value === 'string' ? value : null);
  const rule = parseViewRuleField(colId);
  return rule && withViewRule(options, rule.scope, rule.targetId, typeof value === 'string' ? value : null);
}

/** A table's own texts, by the cells that hold them. */
const TABLE_TEXTS: Record<string, 'title' | 'tagline' | 'description' | undefined> = { full_name: 'title', tagline: 'tagline', description: 'description' };

/** A table with one of its cells set (a cell that says nothing about the list of tables changes nothing). */
function withTableCell(table: ApiTable, columnId: string, value: unknown): ApiTable {
  const ownText = TABLE_TEXTS[columnId];
  if (ownText) return { ...table, [ownText]: ownText === 'title' ? text(value) : text(value) || null };
  if (columnId === 'class_ids') return Array.isArray(value) ? { ...table, class_ids: listOf(value) } : table;
  const options = withViewOption(table.view_options ?? {}, columnId, value);
  return options ? { ...table, view_options: options } : table;
}

/** A table made on this device and not in a read yet, as the read would list it. */
function createdTable(change: QueuedChange): ApiTable {
  const values = Object.entries((change.data['values'] ?? {}) as Record<string, unknown>);
  const bare: ApiTable = { id: text(change.data['id']), title: '', tagline: null, description: null };
  return values.reduce((table, [columnId, value]) => withTableCell(table, columnId, value), bare);
}

/** The list with one cell of a table set: the same list when that changes nothing in it. */
function withCell(tables: ApiTable[], tableId: string, columnId: string, value: unknown): ApiTable[] {
  const before = tables.find((table) => table.id === tableId);
  const after = before && withTableCell(before, columnId, value);
  if (!after || JSON.stringify(after) === JSON.stringify(before)) return tables;
  return tables.map((table) => (table === before ? after : table));
}

/** The list with what this device changed in it (tables made, renamed, set up, deleted). */
export function overlayTables(tables: ApiTable[], queue: readonly QueuedChange[]): ApiTable[] {
  const changes = queue.filter((change) => text(change.data?.['table_id']) === TABLES_TABLE_ID);
  let result = tables;
  for (const change of changes) {
    const tableId = text(change.data[change.kind === 'create_row' ? 'id' : 'row_id']);
    if (change.kind === 'create_row') {
      if (!result.some((table) => table.id === tableId)) result = [...result, createdTable(change)];
    } else if (change.kind === 'delete_row') {
      if (!restoredAfter(change, changes)) result = result.filter((table) => table.id !== tableId);
    } else if (change.kind === 'patch_cell') {
      result = withCell(result, tableId, text(change.data['col_id']), change.data['value']);
    }
  }
  return result;
}

/**
 * The list after an event: a table renamed or set up, here or elsewhere. Tables made, shared or deleted change what
 * the reader may open, which only the server knows: the list is read again (SyncClient.readAgain$).
 */
export function tablesAfter(tables: ApiTable[], event: ServerEvent): ApiTable[] {
  if (!('cell_value' in event) || event.cell_value.table_id !== TABLES_TABLE_ID) return tables;
  return withCell(tables, event.cell_value.row_id, event.cell_value.col_id, event.cell_value.value);
}
