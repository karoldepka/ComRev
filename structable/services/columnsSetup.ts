import { formatPx, parseCssLength } from '../utils/cssLength';
import {
  ADD_COL_VIRTUAL_COLUMN,
  ADD_COL_VIRTUAL_ID,
  CLASSES_COL_ID,
  CLASSES_COLUMN,
  FULL_NAME_COL_ID,
  PARENT_CHILD_FIELD_ID,
  ROW_NUM_COL_ID,
  ROW_NUM_COLUMN,
  TABLES_TABLE_ID,
  columnsFromMetadata,
  deriveColumns,
  orderColumns,
  relationshipIds,
  type Column,
} from '../components/tree-table/columns';
import { expandMatrixColumns, isMatrixTypes } from '../components/tree-table/matrix';
import { instancesFor } from '../components/tree-table/classInstances';
import { rowTitle } from '../components/tree-table/search';
import { CLASSES_TABLE_ID } from './hardcodedClasses';
import { formulaError } from './formula';
import { localStore } from './localStore';
import { POSITION_FIELD, sortByPosition } from './rowOrder';
import type { SyncClient } from './syncClient';
import type { ApiCustomColumn, ApiHiddenColumn, DataRow, PagedResponse } from '../types/table';
import logger from '../utils/logger';

export { COLUMNS_SETUP_PREFIX } from './virtualTables';
import { COLUMNS_SETUP_PREFIX } from './virtualTables';
export const VISIBLE_COL_ID = 'visible';
export const FROZEN_COL_ID = 'is_frozen';
export const WIDTH_COL_ID = 'width';
export const TYPE_COL_ID = 'type';
export const EXPRESSION_COL_ID = 'expression';
export const DESCRIPTION_COL_ID = 'description';
export const READ_ONLY_COL_ID = 'read_only';
export const SETUP_ID_COL_ID = 'id';

const FULL_NAME_DEFAULT_WIDTH = 300;
const MIN_COLUMN_WIDTH = 40;
const MAX_COLUMN_WIDTH = 2000;

export function columnsSetupTableId(targetTableId: string): string {
  return `${COLUMNS_SETUP_PREFIX}${targetTableId}`;
}

export function parseColumnsSetupTableId(tableId: string): string | null {
  return tableId.startsWith(COLUMNS_SETUP_PREFIX) ? tableId.slice(COLUMNS_SETUP_PREFIX.length) : null;
}

/** Schema of the Columns setup TreeTable view (one row per column of the target table). */
export const COLUMNS_SETUP_COLUMNS: ApiCustomColumn[] = [
  {
    id: FULL_NAME_COL_ID,
    title: 'Column',
    description: 'Column display name',
    expression: null,
    position_before: null,
    position_after: null,
    read_only: false,
    is_frozen: true,
    types: ['text'],
    data_types: ['text'],
  },
  {
    id: VISIBLE_COL_ID,
    title: 'Visible',
    description: 'Checked = visible in the table, unchecked = hidden',
    expression: null,
    position_before: null,
    position_after: FULL_NAME_COL_ID,
    read_only: false,
    types: ['boolean'],
    data_types: ['boolean'],
  },
  {
    id: FROZEN_COL_ID,
    title: 'Frozen',
    description: 'Stay pinned on the left while scrolling horizontally',
    expression: null,
    position_before: null,
    position_after: VISIBLE_COL_ID,
    read_only: false,
    types: ['boolean'],
    data_types: ['boolean'],
  },
  {
    id: WIDTH_COL_ID,
    title: 'Width',
    description: 'Column width on this device: 300, 300 px, 20em, 12 rem, 40ch, 3in… (kept in px)',
    expression: null,
    position_before: null,
    position_after: FROZEN_COL_ID,
    read_only: false,
    types: ['text'],
    data_types: ['text'],
  },
  {
    id: TYPE_COL_ID,
    title: 'Type',
    description: 'Column data type',
    expression: null,
    position_before: null,
    position_after: WIDTH_COL_ID,
    read_only: true,
    types: ['text'],
    data_types: ['text'],
  },
  {
    id: EXPRESSION_COL_ID,
    title: 'Formula',
    description: 'Calculated column formula (jexl)',
    expression: null,
    position_before: null,
    position_after: TYPE_COL_ID,
    read_only: false,
    types: ['text'],
    data_types: ['text'],
  },
  {
    id: DESCRIPTION_COL_ID,
    title: 'Description',
    description: null,
    expression: null,
    position_before: null,
    position_after: EXPRESSION_COL_ID,
    read_only: false,
    types: ['text'],
    data_types: ['text'],
  },
  {
    id: READ_ONLY_COL_ID,
    title: 'Read-only',
    description: null,
    expression: null,
    position_before: null,
    position_after: DESCRIPTION_COL_ID,
    read_only: true,
    types: ['boolean'],
    data_types: ['boolean'],
  },
  {
    id: SETUP_ID_COL_ID,
    title: 'ID',
    description: 'Stable column identifier',
    expression: null,
    position_before: null,
    position_after: READ_ONLY_COL_ID,
    read_only: true,
    types: ['text'],
    data_types: ['text'],
  },
];

export type ColumnsSetupData = {
  customColumns: ApiCustomColumn[];
  customColIds: Set<string>;
  rows: DataRow[];
  hiddenColumns: ApiHiddenColumn[];
  /** Rows of the tables matrix columns refer to, and the classes (kept for `peekColumnsSetupData`). */
  referenceRows: Map<string, DataRow[]>;
  classDataRows: DataRow[];
};

function columnTypeLabel(col: Column): string {
  if (col.id === ROW_NUM_COL_ID || col.id === ADD_COL_VIRTUAL_ID || col.id === CLASSES_COL_ID) return 'built-in';
  if (col.formula) return 'formula';
  if (col.isGroup || (col.subColumns?.length && !isMatrixTypes(col.types))) return 'group';
  return col.types?.length ? col.types.join(', ') : 'text';
}

function resolveTargetColumnTree(
  targetTableId: string,
  customColumns: ApiCustomColumn[],
  sampleRow: DataRow | undefined,
  referenceRows: Map<string, DataRow[]>,
  classDataRows: DataRow[],
): Column[] {
  const dataColumns = expandMatrixColumns(
    customColumns.length > 0
      ? columnsFromMetadata(customColumns, sampleRow)
      : (sampleRow ? deriveColumns(sampleRow) : []),
    (column) => instancesFor(column, referenceRows, classDataRows),
    rowTitle,
  );
  const userDataColumns = dataColumns.filter(
    (col) => col.id !== PARENT_CHILD_FIELD_ID && col.id !== POSITION_FIELD,
  );
  const result = targetTableId === TABLES_TABLE_ID
    ? userDataColumns.filter((col) => col.id !== CLASSES_COL_ID)
    : [...userDataColumns.filter((col) => col.id !== CLASSES_COL_ID), CLASSES_COLUMN];

  let flat = orderColumns(result, localStore.getColumnOrder(targetTableId));

  const treeIndex = flat.findIndex((col) => col.id === FULL_NAME_COL_ID);
  if (treeIndex > 0) {
    flat = flat.map((col, index) => (index < treeIndex ? { ...col, isFrozen: true, leftOfTree: true } : col));
  }
  flat = [...flat.filter((col) => col.isFrozen), ...flat.filter((col) => !col.isFrozen)];
  return flat;
}

export function buildColumnSetupRows(
  targetTableId: string,
  customColumns: ApiCustomColumn[],
  hiddenColumns: ApiHiddenColumn[],
  sampleRow?: DataRow,
  referenceRows: Map<string, DataRow[]> = new Map(),
  classDataRows: DataRow[] = [],
): DataRow[] {
  const hiddenSet = new Set(hiddenColumns.map((c) => c.column_id));
  const customById = new Map(customColumns.map((cc) => [cc.id, cc]));
  const widths = localStore.getColumnWidths(targetTableId);
  const showRowNumbers = localStore.getShowRowNumbers(targetTableId) ?? true;
  const showAddColumn = localStore.getShowAddColumn(targetTableId) ?? true;

  const colTree = resolveTargetColumnTree(targetTableId, customColumns, sampleRow, referenceRows, classDataRows);
  const rows: DataRow[] = [];

  const appendColumnRows = (cols: Column[], topLevel: boolean) => {
    cols.forEach((col, index) => {
      const cc = customById.get(col.id);
      const childIds = col.subColumns?.map((sub) => sub.id) ?? [];
      const isBuiltIn = col.id === ROW_NUM_COL_ID || col.id === ADD_COL_VIRTUAL_ID;
      const defaultWidth = col.id === FULL_NAME_COL_ID ? FULL_NAME_DEFAULT_WIDTH : col.width ?? 120;
      const row: DataRow = {
        id: col.id,
        [FULL_NAME_COL_ID]: col.label,
        [VISIBLE_COL_ID]: col.id === ROW_NUM_COL_ID
          ? showRowNumbers
          : col.id === ADD_COL_VIRTUAL_ID
            ? showAddColumn
            : !hiddenSet.has(col.id),
        [FROZEN_COL_ID]: Boolean(col.isFrozen),
        [WIDTH_COL_ID]: isBuiltIn ? null : formatPx(widths[col.id] ?? defaultWidth),
        [TYPE_COL_ID]: columnTypeLabel(col),
        [EXPRESSION_COL_ID]: cc?.expression ?? col.formula ?? '',
        [DESCRIPTION_COL_ID]: cc?.description ?? '',
        [READ_ONLY_COL_ID]: Boolean(col.readOnly),
        ...(childIds.length > 0 ? { [PARENT_CHILD_FIELD_ID]: childIds } : {}),
        ...(topLevel ? { [POSITION_FIELD]: String(rows.length).padStart(5, '0') } : {}),
      };
      // Built-in virtual controls have readable labels instead of raw single-character symbols.
      if (col.id === ROW_NUM_COL_ID) row[FULL_NAME_COL_ID] = '# (Row numbers)';
      if (col.id === ADD_COL_VIRTUAL_ID) row[FULL_NAME_COL_ID] = '+ (Add column)';
      void index;
      rows.push(row);
      if (col.subColumns?.length) appendColumnRows(col.subColumns, false);
    });
  };

  appendColumnRows([{ ...ROW_NUM_COLUMN, label: '# (Row numbers)' }], true);
  appendColumnRows(colTree, true);
  appendColumnRows([{ ...ADD_COL_VIRTUAL_COLUMN, label: '+ (Add column)', readOnly: true }], true);

  return rows;
}

export async function fetchColumnsSetupData(api: SyncClient, targetTableId: string): Promise<ColumnsSetupData> {
  const [customColumns, hiddenColumns] = await Promise.all([
    api.fetchCustomColumns(targetTableId),
    api.fetchHiddenColumns(),
  ]);

  let sampleRow: DataRow | undefined;
  if (customColumns.length === 0) {
    try {
      const sample = await api.fetchDataRows(targetTableId, new URLSearchParams({ page: '1', per_page: '1' }));
      sampleRow = sample.data[0];
    } catch (error) {
      logger.warn({ error: String(error), targetTableId }, 'columns setup: could not load sample row for derived columns');
    }
  }

  const refTableIds = Array.from(new Set(
    customColumns
      .filter((cc) => cc.ref_table_id && isMatrixTypes(cc.types))
      .map((cc) => cc.ref_table_id!),
  ));

  const referenceRows = new Map<string, DataRow[]>();
  let classDataRows: DataRow[] = [];
  if (refTableIds.length > 0) {
    const refParams = new URLSearchParams({ page: '1', per_page: '500' });
    const [classesResult, ...refResults] = await Promise.allSettled([
      api.fetchDataRows(CLASSES_TABLE_ID, new URLSearchParams({ page: '1', per_page: '500' })),
      ...refTableIds.map((refId) => api.fetchDataRows(refId, refParams)),
    ]);
    if (classesResult.status === 'fulfilled') classDataRows = classesResult.value.data;
    refTableIds.forEach((refId, idx) => {
      const res = refResults[idx];
      if (res?.status === 'fulfilled') referenceRows.set(refId, res.value.data);
    });
  }

  const customColIds = new Set(customColumns.map((cc) => cc.id));
  const rows = buildColumnSetupRows(targetTableId, customColumns, hiddenColumns, sampleRow, referenceRows, classDataRows);
  return { customColumns, customColIds, rows, hiddenColumns, referenceRows, classDataRows };
}

/** The setup without the columns `columnIds` (shown at once while their deletion is sent). */
export function setupDataWithoutColumns(targetTableId: string, last: ColumnsSetupData, columnIds: string[]): ColumnsSetupData {
  const gone = new Set(columnIds);
  const byId = new Map(last.customColumns.map((cc) => [cc.id, cc]));
  // A deleted group's columns stay, one level up (where the group was), as the server keeps them.
  const placeOf = (cc: ApiCustomColumn): ApiCustomColumn => {
    const parent = cc.parent_ids?.at(-1);
    const removedParent = parent && gone.has(parent) ? byId.get(parent) : undefined;
    return removedParent ? placeOf({ ...cc, parent_ids: removedParent.parent_ids ?? [], tree_parent_id: removedParent.tree_parent_id }) : cc;
  };
  const customColumns = last.customColumns.filter((cc) => !gone.has(cc.id)).map(placeOf);
  const rows = buildColumnSetupRows(targetTableId, customColumns, last.hiddenColumns, undefined, last.referenceRows, last.classDataRows);
  return { ...last, customColumns, customColIds: new Set(customColumns.map((cc) => cc.id)), rows };
}

/** The setup with these columns (and this device's column order, read again): shown at once after a change. */
export function setupDataWithColumns(targetTableId: string, last: ColumnsSetupData, customColumns: ApiCustomColumn[]): ColumnsSetupData {
  const rows = buildColumnSetupRows(targetTableId, customColumns, last.hiddenColumns, undefined, last.referenceRows, last.classDataRows);
  return { ...last, customColumns, customColIds: new Set(customColumns.map((cc) => cc.id)), rows };
}

/**
 * Column ids of the setup's tree in display order after `rowId` moves into `newSiblings` (its new parent's children,
 * or the top-level rows): the device's column order to keep. Built-in controls (# and +) are not columns.
 */
export function columnOrderAfterMove(rows: DataRow[], rowId: string, parentId: string | null, newSiblings: string[]): string[] {
  const byId = new Map(rows.map((row) => [String(row['id'] ?? ''), row]));
  const childIds = (id: string) => (id === parentId ? newSiblings : relationshipIds(byId.get(id), PARENT_CHILD_FIELD_ID).filter((child) => child !== rowId));
  const topLevel = parentId === null
    ? newSiblings
    : sortByPosition(rows.filter((row) => row[POSITION_FIELD] !== undefined)).map((row) => String(row['id'] ?? '')).filter((id) => id !== rowId);
  const order: string[] = [];
  const visit = (id: string) => {
    if (id !== ROW_NUM_COL_ID && id !== ADD_COL_VIRTUAL_ID) order.push(id);
    childIds(id).forEach(visit);
  };
  topLevel.forEach(visit);
  return order;
}

/**
 * The columns setup from this tab's copies (queued changes on top: a column just added shows at once), reusing
 * the last answer's reference rows. Undefined when this tab has not read the target's columns yet.
 */
export function peekColumnsSetupData(api: SyncClient, targetTableId: string, last: ColumnsSetupData | null): ColumnsSetupData | undefined {
  const customColumns = api.peekCustomColumns(targetTableId);
  const hiddenColumns = api.peekHiddenColumns();
  if (!customColumns || customColumns.length === 0 || !hiddenColumns) return undefined;
  const referenceRows = last?.referenceRows ?? new Map<string, DataRow[]>();
  const classDataRows = last?.classDataRows ?? [];
  const rows = buildColumnSetupRows(targetTableId, customColumns, hiddenColumns, undefined, referenceRows, classDataRows);
  return { customColumns, customColIds: new Set(customColumns.map((cc) => cc.id)), rows, hiddenColumns, referenceRows, classDataRows };
}

function parseBooleanFilter(value: string): boolean | null {
  const norm = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'visible', 'checked'].includes(norm)) return true;
  if (['false', '0', 'no', 'hidden', 'unchecked'].includes(norm)) return false;
  return null;
}

function matchesParams(row: DataRow, params: URLSearchParams): boolean {
  const q = params.get('q')?.trim().toLowerCase();
  if (q) {
    const haystack = [
      row[FULL_NAME_COL_ID],
      row[SETUP_ID_COL_ID],
      row[TYPE_COL_ID],
      row[EXPRESSION_COL_ID],
      row[DESCRIPTION_COL_ID],
    ]
      .filter((v) => v != null)
      .map(String)
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }

  const nameLike = params.get(`${FULL_NAME_COL_ID}_like`)?.trim().toLowerCase();
  if (nameLike && !String(row[FULL_NAME_COL_ID] ?? '').toLowerCase().includes(nameLike)) {
    return false;
  }

  const widthMin = params.get(`${WIDTH_COL_ID}_min`);
  if (widthMin != null && widthMin.trim() !== '') {
    const minVal = Number(widthMin);
    const cellVal = parseCssLength(row[WIDTH_COL_ID]) ?? Number.NaN;
    if (Number.isFinite(minVal) && (!Number.isFinite(cellVal) || cellVal < minVal)) return false;
  }

  for (const boolCol of [VISIBLE_COL_ID, FROZEN_COL_ID, READ_ONLY_COL_ID]) {
    const raw = params.get(boolCol);
    if (raw != null && raw.trim() !== '') {
      const expected = parseBooleanFilter(raw);
      if (expected !== null && Boolean(row[boolCol]) !== expected) return false;
    }
  }

  return true;
}

export function queryColumnsSetupRows(allRows: DataRow[], params: URLSearchParams): PagedResponse {
  const filtered = allRows.filter((row) => matchesParams(row, params));
  const sortParam = params.get('sort') ?? `${POSITION_FIELD}:asc`;
  const [sortCol = POSITION_FIELD, sortDir = 'asc'] = sortParam.split(':');
  const dir = sortDir === 'desc' ? -1 : 1;

  const sorted = sortCol === POSITION_FIELD && dir === 1
    ? sortByPosition(filtered)
    : [...filtered].sort((a, b) => {
        const av = a[sortCol];
        const bv = b[sortCol];
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
        if (typeof av === 'boolean' && typeof bv === 'boolean') return (Number(av) - Number(bv)) * dir;
        return String(av).localeCompare(String(bv), undefined, { numeric: true }) * dir;
      });

  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);
  const perPage = Math.max(1, Number(params.get('per_page') ?? 50) || 50);
  const start = (page - 1) * perPage;
  return {
    data: sorted.slice(start, start + perPage),
    total: sorted.length,
    page,
    per_page: perPage,
  };
}

export function isColumnSetupCellEditable(
  rowId: string,
  colId: string,
  customColIds: ReadonlySet<string>,
): boolean {
  if (colId === VISIBLE_COL_ID) return true;
  if (colId === WIDTH_COL_ID) return rowId !== ROW_NUM_COL_ID && rowId !== ADD_COL_VIRTUAL_ID;
  if (colId === FULL_NAME_COL_ID || colId === FROZEN_COL_ID || colId === EXPRESSION_COL_ID || colId === DESCRIPTION_COL_ID) {
    return customColIds.has(rowId);
  }
  return false;
}

export async function applyColumnSetupCellEdit(
  api: SyncClient,
  targetTableId: string,
  rowId: string,
  colId: string,
  value: unknown,
  customColumns: ApiCustomColumn[],
): Promise<ApiCustomColumn[] | undefined> {
  if (colId === VISIBLE_COL_ID) {
    const visible = value === true;
    if (rowId === ROW_NUM_COL_ID) {
      localStore.setShowRowNumbers(targetTableId, visible);
      return undefined;
    }
    if (rowId === ADD_COL_VIRTUAL_ID) {
      localStore.setShowAddColumn(targetTableId, visible);
      return undefined;
    }
    if (visible) await api.removeHiddenColumn(rowId);
    else await api.addHiddenColumn(rowId);
    return undefined;
  }

  if (colId === WIDTH_COL_ID) {
    const parsed = parseCssLength(value);
    if (parsed === undefined || parsed <= 0) {
      throw new Error('Width must be a positive length, e.g. 300, 300 px, 20em, 12 rem, 40ch');
    }
    const clamped = Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.round(parsed)));
    const widths = localStore.getColumnWidths(targetTableId);
    localStore.setColumnWidths(targetTableId, { ...widths, [rowId]: clamped });
    return undefined;
  }

  if (colId === FROZEN_COL_ID) {
    const saved = await api.setColumnFrozen(targetTableId, rowId, value === true);
    return customColumns.map((cc) => (cc.id === saved.id ? saved : cc));
  }

  const existing = customColumns.find((cc) => cc.id === rowId);
  if (!existing) throw new Error(`Column "${rowId}" metadata cannot be edited here`);

  const strValue = value == null ? '' : String(value);
  let nextTitle = existing.title;
  let nextDescription = existing.description;
  let nextExpression = existing.expression;

  if (colId === FULL_NAME_COL_ID) {
    nextTitle = strValue.trim() || null;
  } else if (colId === DESCRIPTION_COL_ID) {
    nextDescription = strValue.trim() || null;
  } else if (colId === EXPRESSION_COL_ID) {
    const trimmed = strValue.trim();
    if (trimmed) {
      const err = formulaError(trimmed);
      if (err) throw new Error(err);
    }
    nextExpression = trimmed || null;
  } else {
    throw new Error(`Column property "${colId}" is read-only`);
  }

  await api.createCustomColumn(targetTableId, {
    title: nextTitle,
    description: nextDescription,
    expression: nextExpression,
    position_before: existing.position_before,
    position_after: existing.position_after,
    types: existing.types,
    data_types: existing.data_types,
    ref_table_id: existing.ref_table_id,
    ref_class_ids: existing.ref_class_ids ?? [],
  }, rowId);

  return customColumns.map((cc) => (
    cc.id === rowId
      ? { ...cc, title: nextTitle, description: nextDescription, expression: nextExpression }
      : cc
  ));
}
