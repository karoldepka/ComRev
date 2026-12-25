import type { ColumnDataType } from '../AddColumnDialog';
import { isMatrixTypes, matrixColumnTypes, type MatrixCell, type MatrixValueType } from './matrix';
import { TRIANGULAR_TYPE } from './triangular';
import { DEFAULT_RATING_MAX, isRatingColumnType, ratingTypes } from '../RatingStars';
import type { ColType } from '../../utils/columnFilters';
import logger from '../../utils/logger';
import { formatNumericStringWithSpaces } from '../../utils/formatting';
import type { ApiCustomColumn, DataRow } from '../../types/table';
import type { StoredSort } from '../../services/localStore';
import { readTypedNumber, typedNumberProblem } from '../../services/numberInput';

/** One sort level as the rows API reads it: `col:dir[:type]`. */
function sortLevelParam(sort: StoredSort, customColumns: ApiCustomColumn[]): string {
  const sortColumn = customColumns.find((cc) => cc.id === sort.col);
  const sortType = sortColumn?.data_types?.[0] ?? sort.colType ?? sortColumn?.types?.[0];
  return sortType ? `${sort.col}:${sort.dir}:${sortType}` : `${sort.col}:${sort.dir}`;
}

/** `sort` query param for the rows API: the levels, first first, comma-separated (services/sortLevels.ts). */
export function sortParam(sort: StoredSort, customColumns: ApiCustomColumn[], thenBy: readonly StoredSort[] = []): string {
  return [sort, ...thenBy].map((level) => sortLevelParam(level, customColumns)).join(',');
}

// ── Constants ──────────────────────────────────────────────────────────────────

export const ADD_COL_VIRTUAL_ID = '__add-col__';
export const ADD_COL_HEADER_KEY = `header:${ADD_COL_VIRTUAL_ID}:0`;
export const ADD_COL_VIRTUAL_COLUMN = { id: ADD_COL_VIRTUAL_ID, label: '+' };

export const ROW_NUM_COL_ID = '__row_num__';
/** '#' as a column for selection/navigation; its cell stands for the whole row. */
export const ROW_NUM_COLUMN: Column = { id: ROW_NUM_COL_ID, label: '#', readOnly: true };
export const ROW_NUM_HEADER_KEY = `header:${ROW_NUM_COL_ID}:0`;
export const ROW_NUM_COL_MIN_WIDTH = 40;
/** Remark target column of a remark on a whole node (not on one of its cells); shown in the '#' cell. */
export const NODE_REMARK_COLUMN_ID = '__node__';

export const CLASSES_COL_ID = 'classes';
/** Built-in: a node's classes with every class they inherit from (see `effectiveClassIds`). */
export const EFFECTIVE_CLASSES_COL_ID = 'effective_classes';
export const FULL_NAME_COL_ID = 'full_name';
export const ID_COL_ID = 'id';
export const PARENT_CHILD_FIELD_ID = 'parent_child';

/** Columns holding the node itself or its structure, never numbers to add up (the bottom bar's totals skip them). */
export const NOT_TOTALLED_COLUMNS: ReadonlySet<string> = new Set([
  FULL_NAME_COL_ID, ID_COL_ID, CLASSES_COL_ID, PARENT_CHILD_FIELD_ID, ROW_NUM_COL_ID, ADD_COL_VIRTUAL_ID,
]);
export { TABLES_TABLE_ID } from '../../services/nodeScope';
export const TABLES_TABLE_PATH = '/tables';
export const OPENABLE_TABLE_CELL_COLUMNS = new Set([ID_COL_ID, FULL_NAME_COL_ID]);

// ── Local types ────────────────────────────────────────────────────────────────

export type Column = {
  id: string;
  label: string;
  width?: number;
  minWidth?: number;
  customColumnId?: string;
  readOnly?: boolean;
  isFrozen?: boolean;
  /** Placed left of the name (tree) column: frozen with it, as long as it stays there. */
  leftOfTree?: boolean;
  types?: string[];
  dataTypes?: string[];
  filterType?: ColType | null;
  sourcePath?: string[] | null;
  refTableId?: string | null;
  /** Reference columns: only rows of these classes (or their subclasses) can be picked; empty = any row. */
  refClassIds?: string[];
  /** A matrix sub-column: whose value at which instance. */
  matrix?: MatrixCell;
  /** A matrix sub-column's attribute (its parent column's name), for naming the cell outside the table header. */
  attributeLabel?: string;
  /** Calculated column: its formula (services/formula.ts); its cells are not edited. */
  formula?: string;
  /** Header-only column that groups its sub-columns and has no value cells. */
  isGroup?: boolean;
  /** Every node with this attribute should have a value in it (an empty cell is marked, never refused). */
  required?: boolean;
  /** The attribute's validation rule (services/validation.ts); applies wherever the attribute appears. */
  validation?: string;
  subColumns?: Column[];
};

export const CLASSES_COLUMN: Column = {
  id: CLASSES_COL_ID,
  label: 'Classes',
  width: 160,
  minWidth: 120,
  readOnly: true,
  types: ['jsonb'],
};

export type HeaderCell = { column: Column; colSpan: number; rowSpan: number; depth: number };
export type TreeRow = {
  row: DataRow;
  rowId: string;
  /** Ancestor ids + own id: unique per displayed row (a row can show under several parents) and stable across moves. */
  pathKey: string;
  depth: number;
  parentId: string | null;
  childIds: string[];
  hasChildren: boolean;
  isExpanded: boolean;
};

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * The tree rows, each the previous object when nothing about it changed: rows that memoize on their TreeRow
 * (MemoRow) then skip the render, so an edit re-renders the rows it touches, not the whole table.
 */
export function keepUnchangedTreeRows(previous: readonly TreeRow[], next: TreeRow[]): TreeRow[] {
  if (previous.length === 0) return next;
  const previousByPath = new Map(previous.map((treeRow) => [treeRow.pathKey, treeRow]));
  return next.map((treeRow) => {
    const old = previousByPath.get(treeRow.pathKey);
    const same = old && old.row === treeRow.row && old.depth === treeRow.depth && old.parentId === treeRow.parentId
      && old.isExpanded === treeRow.isExpanded && sameIds(old.childIds, treeRow.childIds);
    return same ? old : treeRow;
  });
}

// ── Utility functions ──────────────────────────────────────────────────────────

export function labelFor(key: string): string {
  if (key === 'stars_diff') return 'Stars diff';
  return key
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function columnLabel(cc: ApiCustomColumn): string {
  const title = cc.title?.trim();
  return title && title.length > 0 ? title : labelFor(cc.id);
}

export function rowClassIds(row: DataRow | undefined): string[] {
  const value = row?.[CLASSES_COL_ID];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function relationshipIds(row: DataRow | undefined, fieldId: string): string[] {
  const value = row?.[fieldId];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function appendUniqueId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids : [...ids, id];
}

export function insertIdAfter(ids: string[], afterId: string | null | undefined, id: string): string[] {
  const withoutId = ids.filter((candidate) => candidate !== id);
  if (!afterId) return [...withoutId, id];
  const idx = withoutId.indexOf(afterId);
  if (idx < 0) return [...withoutId, id];
  return [...withoutId.slice(0, idx + 1), id, ...withoutId.slice(idx + 1)];
}

export function deriveColumns(row: DataRow): Column[] {
  const keys = Object.keys(row);
  const sorted = [
    ...(keys.includes(FULL_NAME_COL_ID) ? [FULL_NAME_COL_ID] : []),
    ...(keys.includes('name') ? ['name'] : []),
    ...keys.filter((k) => k !== FULL_NAME_COL_ID && k !== 'name'),
  ];
  return sorted.map((key) => {
    const val = row[key];
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      return {
        id: key,
        label: labelFor(key),
        width: 80,
        minWidth: 40,
        subColumns: Object.keys(val as Record<string, unknown>).map((sub) => ({
          id: `${key}__${sub}`,
          label: sub,
          width: 70,
          minWidth: 40,
          sourcePath: [key, sub],
        })),
      };
    }
    return { id: key, label: labelFor(key), width: 120, minWidth: 60, isFrozen: key === FULL_NAME_COL_ID };
  });
}

export function isColumnReadOnly(cc: ApiCustomColumn): boolean {
  return cc.readOnly ?? cc.read_only ?? !(cc.is_editable ?? true);
}

export function columnTypesForDataType(
  columnType: ColumnDataType,
  matrixValueType: MatrixValueType = 'text',
  ratingMax: number = DEFAULT_RATING_MAX,
): { types: string[]; data_types: string[] } {
  if (columnType === 'matrix') return matrixColumnTypes(matrixValueType);
  if (columnType === 'rating') return { types: ratingTypes(ratingMax), data_types: ['numeric'] };
  if (columnType === 'boolean') return { types: ['boolean'], data_types: ['boolean'] };
  // Three states: true, false, or no value (null).
  if (columnType === 'tristate') return { types: ['boolean', TRISTATE_TYPE], data_types: ['boolean'] };
  // An ISO 8601 timestamp (shown in the viewer's time zone; typed in several forms, see parseTimestampInput).
  if (columnType === 'timestamp') return { types: [TIMESTAMP_TYPE], data_types: ['text'] };
  if (columnType === 'number') return { types: [NUMBER_TYPE], data_types: ['numeric'] };
  // Cell value: {min, max} plus mode when given (see triangular.ts).
  if (columnType === 'triangular') return { types: [TRIANGULAR_TYPE], data_types: ['text'] };
  // Reference cell value is the referenced row's id (text); many-to-many holds a list of ids.
  if (columnType === 'reference') return { types: [REFERENCE_TYPE], data_types: ['text'] };
  if (columnType === 'reference_multi') return { types: [REFERENCE_TYPE, ARRAY_TYPE], data_types: ['text'] };
  // File cell value is a list of file refs; bytes live in the backend's file store.
  if (columnType === 'file') return { types: [FILE_TYPE], data_types: ['text'] };
  return { types: ['text'], data_types: ['text'] };
}

export function isRatingColumn(column: Column): boolean {
  return isRatingColumnType(column.types);
}

export function isBooleanColumn(column: Column): boolean {
  return column.matrix?.valueType === 'boolean' || Boolean(column.types?.includes('boolean'));
}

export const TRISTATE_TYPE = 'tristate';
export const TIMESTAMP_TYPE = 'timestamptz';

/** A yes / no / not-set column (a boolean column that also keeps "not set" apart from "no"). */
export function isTriStateColumn(column: Column): boolean {
  return Boolean(column.types?.includes(TRISTATE_TYPE));
}

export function isTimestampColumn(column: Column): boolean {
  return Boolean(column.types?.includes(TIMESTAMP_TYPE));
}

/**
 * The value a click (or Enter) on a checkbox cell sets: three-state cells go not set → yes → no → not set;
 * two-state ones start not set too, then yes ↔ no.
 */
export function nextBooleanValue(column: Column, current: unknown): boolean | null {
  if (isTriStateColumn(column)) return current === true ? false : current === false ? null : true;
  // Not set (a new cell) → yes, then yes ↔ no; Backspace clears it back to not set.
  return current !== true;
}

export const NUMBER_TYPE = 'numeric';

export function isNumericColumn(column: Column): boolean {
  return column.filterType === 'numeric' || Boolean(column.types?.includes(NUMBER_TYPE));
}

/** A user-entered number column (not a rating, which is numeric too but edited as stars). */
export function isNumberColumn(column: Column): boolean {
  return Boolean(column.types?.includes(NUMBER_TYPE));
}

/**
 * Text typed or pasted into a number cell: blank → null; numbers as Sheets reads them (services/numberInput.ts); or
 * why it is not one, in words.
 */
export function parseNumberInput(text: string): { ok: true; value: number | null } | { ok: false; reason: string } {
  const read = readTypedNumber(text);
  return read.ok ? read : { ok: false, reason: typedNumberProblem(text, read) };
}

/** A cell showing a number (right-aligned): a JSON number, or a numeric string in a numeric column. Ratings render as stars. */
export function isNumericCell(column: Column, value: unknown): boolean {
  if (isRatingColumn(column)) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && isNumericColumn(column) && formatNumericStringWithSpaces(value) !== null;
}

export function isSortableColumn(
  column: { matrix?: unknown; formula?: string; types?: readonly string[] },
  isLeaf: boolean,
): boolean {
  return isLeaf && !column.matrix && !column.formula && !column.types?.includes(TRIANGULAR_TYPE);
}

export const REFERENCE_TYPE = 'reference';
export const FILE_TYPE = 'file';

export function isFileColumn(column: Column): boolean {
  return !!column.types?.includes(FILE_TYPE);
}

/** Marks a reference column as multi-select: types ['reference', 'array'], the cell holds a list of row ids. */
export const ARRAY_TYPE = 'array';

/** Reference to row(s) of `column.refTableId`: one row id, or a list when multi-select. */
export function isReferenceColumn(column: Column): column is Column & { refTableId: string } {
  return !!column.refTableId && !!column.types?.includes(REFERENCE_TYPE);
}

export function isMultiReferenceColumn(column: Column): boolean {
  return isReferenceColumn(column) && !!column.types?.includes(ARRAY_TYPE);
}

/** The row ids in a reference cell, whether it holds one id or a list. */
export function referenceIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  return value == null || value === '' ? [] : [String(value)];
}

export function insertPositioned(
  list: Column[],
  col: Column,
  positionBefore: string | null | undefined,
  positionAfter: string | null | undefined,
): void {
  const afterIdx = positionAfter
    ? list.findIndex((c) => c.id === positionAfter || c.customColumnId === positionAfter)
    : -1;
  if (afterIdx >= 0) {
    list.splice(afterIdx + 1, 0, col);
    return;
  }
  const beforeIdx = positionBefore
    ? list.findIndex((c) => c.id === positionBefore || c.customColumnId === positionBefore)
    : -1;
  list.splice(beforeIdx >= 0 ? beforeIdx : list.length, 0, col);
}

export function columnsFromMetadata(customColumns: ApiCustomColumn[]): Column[] {
  const colMap = new Map<string, Column>();
  const syntheticRootIds = new Set<string>();
  for (const cc of customColumns) {
    if (!cc.id) {
      logger.error({ column: cc }, 'custom column metadata missing id');
      continue;
    }
    colMap.set(cc.id, {
      id: cc.id,
      customColumnId: cc.id,
      label: columnLabel(cc),
      width: 150,
      minWidth: 60,
      readOnly: isColumnReadOnly(cc),
      isFrozen: cc.is_frozen ?? false,
      isGroup: cc.is_group ?? false,
      ...(cc.is_group ? { subColumns: [] } : {}),
      types: cc.types ?? ['text'],
      dataTypes: cc.data_types ?? ['text'],
      filterType: cc.types?.includes(REFERENCE_TYPE) ? 'reference' : (cc.data_types?.[0] as ColType | undefined) ?? null,
      sourcePath: cc.source_path ?? null,
      refTableId: cc.ref_table_id ?? null,
      refClassIds: cc.ref_class_ids ?? [],
      formula: cc.expression?.trim() || undefined,
      ...(cc.required ? { required: true } : {}),
      ...(cc.validation?.trim() ? { validation: cc.validation } : {}),
    });
  }

  const root: Column[] = [];
  for (const cc of customColumns) {
    const col = colMap.get(cc.id);
    if (!col) continue;
    const parentId = cc.parent_ids?.length ? cc.parent_ids[cc.parent_ids.length - 1] : null;
    let parentCol = parentId ? colMap.get(parentId) : null;
    if (parentId && !parentCol) {
      parentCol = {
        id: parentId,
        customColumnId: parentId,
        label: labelFor(parentId),
        width: 150,
        minWidth: 60,
        readOnly: true,
        isGroup: true,
        subColumns: [],
      };
      colMap.set(parentId, parentCol);
      syntheticRootIds.add(parentId);
    }
    if (parentCol) {
      if (!parentCol.subColumns) parentCol.subColumns = [];
      insertPositioned(parentCol.subColumns, col, cc.position_before, cc.position_after);
    } else {
      insertPositioned(root, col, cc.position_before, cc.position_after);
    }
  }
  for (const id of syntheticRootIds) {
    const col = colMap.get(id);
    if (col) insertPositioned(root, col, null, null);
  }
  return root;
}

export function getLeafColumns(cols: Column[]): Column[] {
  // An empty group is a leaf (shown as an empty column, so columns can be dropped into it).
  return cols.flatMap((c) => (c.subColumns?.length ? getLeafColumns(c.subColumns) : [c]));
}

export function getVisibleLeafColumns(col: Column, hidden: Set<string>): Column[] {
  if (col.isGroup && col.subColumns?.length) return col.subColumns.flatMap((child) => getVisibleLeafColumns(child, hidden));
  if (!col.subColumns?.length) return hidden.has(col.id) ? [] : [col];
  return col.subColumns.flatMap((ch) => getVisibleLeafColumns(ch, hidden));
}

export function getColumnDepth(cols: Column[]): number {
  return cols.reduce((d, c) => Math.max(d, c.subColumns ? 1 + getColumnDepth(c.subColumns) : 1), 0);
}

export function buildHeaderRows(cols: Column[], maxDepth: number, hidden: Set<string>): HeaderCell[][] {
  const rows: HeaderCell[][] = Array.from({ length: maxDepth }, () => []);

  function traverse(col: Column, depth: number): { colSpan: number; visible: boolean } {
    if (col.isGroup && col.subColumns?.length) {
      const childResults = col.subColumns.map((ch) => traverse(ch, depth + 1));
      const colSpan = childResults.reduce((sum, result) => sum + (result.visible ? result.colSpan : 0), 0);
      if (colSpan === 0) return { colSpan: 0, visible: false };
      rows[depth - 1].push({ column: col, colSpan, rowSpan: 1, depth });
      return { colSpan, visible: true };
    }
    const isLeaf = !col.subColumns?.length;
    if (isLeaf) {
      if (hidden.has(col.id)) return { colSpan: 0, visible: false };
      rows[depth - 1].push({ column: col, colSpan: 1, rowSpan: maxDepth - depth + 1, depth });
      return { colSpan: 1, visible: true };
    }
    const childResults = col.subColumns!.map((ch) => traverse(ch, depth + 1));
    const colSpan = childResults.reduce((s, r) => s + (r.visible ? r.colSpan : 0), 0);
    if (colSpan === 0) return { colSpan: 0, visible: false };
    rows[depth - 1].push({ column: col, colSpan, rowSpan: 1, depth });
    return { colSpan, visible: true };
  }

  cols.forEach((c) => traverse(c, 1));
  return rows.map((r) => r.filter((cell) => cell.colSpan > 0));
}

/** A group column: made as one, or holding columns (e.g. one made before groups were saved as such). */
export function isGroupColumn(column: ApiCustomColumn, all: readonly ApiCustomColumn[]): boolean {
  return Boolean(column.is_group) || all.some((other) => other.parent_ids?.at(-1) === column.id);
}

/** Column `columnId` and every group above it, nearest first (cycle-safe). */
export function columnLineage(columns: readonly ApiCustomColumn[], columnId: string): string[] {
  const lineage: string[] = [];
  let current: string | undefined = columnId;
  while (current && !lineage.includes(current)) {
    lineage.push(current);
    current = columns.find((column) => column.id === current)?.parent_ids?.at(-1);
  }
  return lineage;
}

/** Why column `columnId` can't go under group `groupId`; null: it can (groups hold groups, to any depth). */
export function intoGroupRefusal(columns: readonly ApiCustomColumn[], columnId: string, groupId: string): string | null {
  return columnLineage(columns, groupId).includes(columnId) ? 'A group cannot go into itself or into a group inside it.' : null;
}

/** A group a new column can go under, named as on screen. */
export type GroupChoice = { id: string; label: string };

/** Every group of a shown column tree (a header holding columns; a matrix's sub-columns are its nodes, not a group). */
export function groupChoicesOf(tree: readonly Column[]): GroupChoice[] {
  return tree.flatMap((col) => {
    const isGroup = col.isGroup || (Boolean(col.subColumns?.length) && !isMatrixTypes(col.types));
    return [...(isGroup ? [{ id: col.id, label: col.label || col.id }] : []), ...groupChoicesOf(col.subColumns ?? [])];
  });
}

/**
 * Columns in this device's order (ids listed first, in that order; the rest after, as they were), inside groups too.
 * A group stands where the first of its columns is listed.
 */
export function orderColumns(columns: Column[], order: string[]): Column[] {
  if (order.length === 0) return columns;
  const rank = new Map(order.map((id, index) => [id, index]));
  const rankOf = (column: Column): number => (column.subColumns?.length
    ? Math.min(...column.subColumns.map(rankOf))
    : rank.get(column.id) ?? Number.MAX_SAFE_INTEGER);
  return columns
    .map((column, index) => ({ column, index }))
    .sort((a, b) => rankOf(a.column) - rankOf(b.column) || a.index - b.index)
    .map(({ column }) => (column.subColumns?.length ? { ...column, subColumns: orderColumns(column.subColumns, order) } : column));
}

/** The class / view at the top of the column tree above column `columnId` (where it goes when taken out of its group). */
export function columnTreeOwner(columns: readonly ApiCustomColumn[], columnId: string): string | null {
  const byId = new Map(columns.map((column) => [column.id, column]));
  let parent = byId.get(columnId)?.tree_parent_id ?? null;
  for (let depth = 0; parent && byId.has(parent) && depth < 32; depth += 1) parent = byId.get(parent)?.tree_parent_id ?? null;
  return parent && !byId.has(parent) ? parent : null;
}

/** A move of column `columnId` in the column tree: from where it sits now into group `toGroupId` (null: out of any group). */
export function columnTreeMove(columns: readonly ApiCustomColumn[], columnId: string, toGroupId: string | null): { from: string; to: string } | null {
  const from = columns.find((column) => column.id === columnId)?.tree_parent_id;
  const to = toGroupId ?? columnTreeOwner(columns, columnId);
  return from && to ? { from, to } : null;
}

/** Column `columnId` (and its tree parent) after it moved into group `groupId` (null: out of any group, under `to`). */
export function withColumnMoved(columns: readonly ApiCustomColumn[], columnId: string, groupId: string | null, to: string | null): ApiCustomColumn[] {
  return columns.map((column) => (column.id === columnId
    ? { ...column, parent_ids: groupId ? [groupId] : [], tree_parent_id: to ?? column.tree_parent_id }
    : column));
}
