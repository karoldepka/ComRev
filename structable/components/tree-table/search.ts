import { rowVal } from '../../utils/rowVal';
import { named, searchList } from '../../utils/listSearch';
import { plainText } from '../../utils/richText';
import type { DataRow } from '../../types/table';
import { FULL_NAME_COL_ID, rowClassIds, type Column, type TreeRow } from './columns';

const MAX_COLUMN_RESULTS = 8;
const MAX_ROW_RESULTS = 16;

export type GlobalSearchResult =
  | {
      id: string;
      kind: 'column';
      tableId: string;
      tableTitle: string;
      columnId: string;
      title: string;
      detail: string;
      hidden: boolean;
    }
  | {
      id: string;
      kind: 'displayed-row';
      tableId: string;
      tableTitle: string;
      rowIndex: number;
      rowId: string;
      /** The row's classes (their icons show before its name, as on every link to an item). */
      classIds: string[];
      columnId: string;
      title: string;
      detail: string;
    }
  | {
      id: string;
      kind: 'all-row';
      tableId: string;
      tableTitle: string;
      rowId: string;
      classIds: string[];
      columnId: string | null;
      title: string;
      detail: string;
      /** Found by a name close to the typed one: it is opened, as no filter for what was typed would show it. */
      opensNode?: boolean;
    }
  | {
      id: string;
      /** A node opened or edited lately (./recentNodes.ts): shown before anything is typed. */
      kind: 'recent-row';
      tableId: string;
      tableTitle: string;
      rowId: string;
      classIds: string[];
      columnId: null;
      title: string;
      detail: string;
    };

/** What global search looks at: this table, selected columns, row names, or all tables and columns. */
export type SearchScope = 'all' | 'columns' | 'row-names' | 'all-tables';

export const SEARCH_SCOPES: { scope: SearchScope; label: string; placeholder: string }[] = [
  { scope: 'all', label: 'All', placeholder: 'Search columns and rows' },
  { scope: 'columns', label: 'Column names', placeholder: 'Search column names' },
  { scope: 'row-names', label: 'Row names', placeholder: 'Search row Full Names' },
  { scope: 'all-tables', label: 'All tables', placeholder: 'Search all tables and columns' },
];

export type GlobalSearchTableData = {
  tableId: string;
  tableTitle: string;
  columns: Column[];
  rows: DataRow[];
};

export type GlobalSearchTarget = {
  tableId: string;
  rowId: string | null;
  columnId: string | null;
  query: string;
  /** Opens the node (zoomed into, as links do) instead of showing its cell among the rows that match. */
  opensNode?: boolean;
};

export function searchText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return plainText(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return value.map(searchText).filter(Boolean).join(' ');
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}

export function rowTitleValue(row: DataRow): unknown {
  // Never the id: ids are not shown by default (only in the address and the advanced properties).
  return rowVal(row, FULL_NAME_COL_ID) ?? rowVal(row, 'fullName') ?? rowVal(row, 'name') ?? rowVal(row, 'title');
}

/** What a node with no name is called (wherever it shows). */
export const NO_NAME = 'Untitled';

/** The node's name as plain text (`NO_NAME` when it has none). */
export function rowTitle(row: DataRow): string {
  const text = searchText(rowTitleValue(row)).trim();
  return text || NO_NAME;
}

/** The node's name as stored, when it is text (it may hold formatting or pictures). */
export function rowRichTitle(row: DataRow): string | undefined {
  const value = rowTitleValue(row);
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function truncateText(text: string, max = 96): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max - 1)}...` : compact;
}

export function includesNeedle(value: unknown, needle: string): boolean {
  return searchText(value).toLowerCase().includes(needle);
}

export type GlobalSearchInput = {
  needle: string;
  scope: SearchScope;
  allLeafColumns: Column[];
  visibleLeafColumns: Column[];
  hiddenColumnIds: Set<string>;
  treeRows: TreeRow[];
  loadedRows: DataRow[];
  /** Server-side matches across all pages (rows already loaded are skipped). */
  serverRows: DataRow[];
  /** Server-side matches and columns for each table when searching globally. */
  allTables?: GlobalSearchTableData[];
  tableId: string;
  tableTitle: string;
  cellSearchValue: (row: DataRow, col: Column) => unknown;
};

const isColumnNamed = (col: Column, needle: string) => `${col.label} ${col.id}`.toLowerCase().includes(needle);

function columnResult(col: Column, { hiddenColumnIds, tableId, tableTitle }: GlobalSearchInput): GlobalSearchResult {
  return {
    id: `column:${col.id}`,
    kind: 'column',
    tableId,
    tableTitle,
    columnId: col.id,
    title: col.label,
    detail: hiddenColumnIds.has(col.id) ? 'Column hidden' : 'Column',
    hidden: hiddenColumnIds.has(col.id),
  };
}

function columnResults(input: GlobalSearchInput): GlobalSearchResult[] {
  return input.allLeafColumns
    .filter((col) => isColumnNamed(col, input.needle))
    .slice(0, MAX_COLUMN_RESULTS)
    .map((col) => columnResult(col, input));
}

function otherTableColumnResult(col: Column, table: GlobalSearchTableData): GlobalSearchResult {
  return {
    id: `column:${table.tableId}:${col.id}`,
    kind: 'column',
    tableId: table.tableId,
    tableTitle: table.tableTitle,
    columnId: col.id,
    title: col.label,
    detail: table.tableTitle,
    hidden: false,
  };
}

function allTableColumnResults(input: GlobalSearchInput): GlobalSearchResult[] {
  return (input.allTables ?? []).flatMap((table) => table.columns
    .filter((col) => isColumnNamed(col, input.needle))
    .map((col) => otherTableColumnResult(col, table)))
    .slice(0, MAX_COLUMN_RESULTS);
}

function firstMatch(row: DataRow, columns: Column[], input: GlobalSearchInput): { col: Column; value: unknown } | null {
  for (const col of columns) {
    const value = input.cellSearchValue(row, col);
    if (includesNeedle(value, input.needle)) return { col, value };
  }
  return null;
}

function matchDetail(match: { col: Column; value: unknown }, needle: string): string {
  return `${match.col.label}: ${excerptAround(searchText(match.value), needle)}`;
}

/** Characters of context kept before a match that is far into the text. */
const EXCERPT_LEAD = 32;

/**
 * The text cut to `max` characters so that the match stays visible: a match far into a long note shows with
 * a little context before it ("…context match context…"), not cut off at the end.
 */
export function excerptAround(text: string, needle: string, max = 96): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const at = needle ? compact.toLowerCase().indexOf(needle) : -1;
  if (at < 0 || at + needle.length <= max - 3) return truncateText(compact, max);
  const start = Math.max(0, at - EXCERPT_LEAD);
  const excerpt = compact.slice(start, start + max - 6);
  return `...${excerpt}${start + excerpt.length < compact.length ? '...' : ''}`;
}

/** Row-name search looks only at Full Name, even when that column is hidden. */
function searchedColumns(input: GlobalSearchInput, columns: Column[]): Column[] {
  return input.scope === 'row-names' ? columns.filter((col) => col.id === FULL_NAME_COL_ID) : columns;
}

function displayedRowResults(input: GlobalSearchInput): GlobalSearchResult[] {
  const results: GlobalSearchResult[] = [];
  const columns = searchedColumns(input, input.scope === 'all-tables' ? input.allLeafColumns : input.visibleLeafColumns);
  input.treeRows.forEach(({ row, rowId }, rowIndex) => {
    if (!rowId || results.length >= MAX_ROW_RESULTS) return;
    const match = firstMatch(row, columns, input);
    if (!match) return;
    results.push({
      id: `displayed:${rowId}:${match.col.id}`,
      kind: 'displayed-row',
      tableId: input.tableId,
      tableTitle: input.tableTitle,
      rowIndex,
      rowId,
      classIds: rowClassIds(row),
      columnId: match.col.id,
      title: rowTitle(row),
      detail: input.scope === 'all-tables'
        ? `${input.tableTitle} · ${matchDetail(match, input.needle)}`
        : matchDetail(match, input.needle),
    });
  });
  return results;
}

function allRowResults(input: GlobalSearchInput): GlobalSearchResult[] {
  const loadedRowIds = new Set(input.loadedRows.map((row) => String(row['id'] ?? '')).filter(Boolean));
  const results: GlobalSearchResult[] = [];
  const columns = searchedColumns(input, input.allLeafColumns);
  for (const row of input.serverRows) {
    const rowId = String(row['id'] ?? '');
    if (!rowId || loadedRowIds.has(rowId)) continue;
    const match = firstMatch(row, columns, input);
    results.push({
      id: `all:${rowId}:${match?.col.id ?? ''}`,
      kind: 'all-row',
      tableId: input.tableId,
      tableTitle: input.tableTitle,
      rowId,
      classIds: rowClassIds(row),
      columnId: match?.col.id ?? null,
      title: rowTitle(row),
      detail: match ? matchDetail(match, input.needle) : 'All rows',
    });
    if (results.length >= MAX_ROW_RESULTS) break;
  }
  return results;
}

function allTableRowResults(input: GlobalSearchInput): GlobalSearchResult[] {
  const loadedRowIds = new Set(input.treeRows.map(({ rowId }) => rowId));
  const results: GlobalSearchResult[] = [];
  for (const table of input.allTables ?? []) {
    const columns = searchedColumns(input, table.columns);
    const tableInput: GlobalSearchInput = table.tableId === input.tableId
      ? input
      : { ...input, cellSearchValue: (item, col) => rowVal(item, col.id, col.sourcePath) };
    for (const row of table.rows) {
      const rowId = String(row['id'] ?? '');
      if (!rowId || (table.tableId === input.tableId && loadedRowIds.has(rowId))) continue;
      const match = firstMatch(row, columns, tableInput);
      if (!match) continue;
      results.push({
        id: `all:${table.tableId}:${rowId}:${match.col.id}`,
        kind: 'all-row',
        tableId: table.tableId,
        tableTitle: table.tableTitle,
        rowId,
        classIds: rowClassIds(row),
        columnId: match.col.id,
        title: rowTitle(row),
        detail: `${table.tableTitle} · ${matchDetail(match, input.needle)}`,
      });
      if (results.length >= MAX_ROW_RESULTS) return results;
    }
  }
  return results;
}

/** A column or row by its name: what the search compares with what was typed when nothing fits it. */
type NamedResult = { searched: string; result: GlobalSearchResult };

function namedColumns(input: GlobalSearchInput): NamedResult[] {
  if (input.scope === 'row-names') return [];
  const searched = (col: Column) => `${col.label} ${col.id}`;
  return input.scope === 'all-tables'
    ? (input.allTables ?? []).flatMap((table) => table.columns.map((col) => ({ searched: searched(col), result: otherTableColumnResult(col, table) })))
    : input.allLeafColumns.map((col) => ({ searched: searched(col), result: columnResult(col, input) }));
}

function namedDisplayedRows(input: GlobalSearchInput): NamedResult[] {
  return input.treeRows.flatMap(({ row, rowId }, rowIndex): NamedResult[] => (rowId ? [{
    searched: searchText(rowTitleValue(row)),
    result: {
      id: `displayed:${rowId}:${FULL_NAME_COL_ID}`,
      kind: 'displayed-row',
      tableId: input.tableId,
      tableTitle: input.tableTitle,
      rowIndex,
      rowId,
      classIds: rowClassIds(row),
      columnId: FULL_NAME_COL_ID,
      title: rowTitle(row),
      detail: input.tableTitle,
    },
  }] : []));
}

function namedOtherRows(input: GlobalSearchInput, tables: readonly Omit<GlobalSearchTableData, 'columns'>[]): NamedResult[] {
  const displayed = new Set(input.treeRows.map(({ rowId }) => rowId));
  return tables.flatMap((table) => table.rows
    .filter((row) => row['id'] && !(table.tableId === input.tableId && displayed.has(String(row['id']))))
    .map((row) => ({
      searched: searchText(rowTitleValue(row)),
      result: {
        id: `all:${table.tableId}:${String(row['id'])}`,
        kind: 'all-row' as const,
        tableId: table.tableId,
        tableTitle: table.tableTitle,
        rowId: String(row['id']),
        classIds: rowClassIds(row),
        columnId: FULL_NAME_COL_ID,
        title: rowTitle(row),
        detail: table.tableTitle,
        opensNode: true,
      },
    })));
}

/**
 * For a search that nothing fits: the columns and rows whose names come closest to it. `others`: rows not shown here
 * that may be meant (hooks/useClosestRows.ts).
 */
export function closestGlobalSearchResults(
  input: GlobalSearchInput,
  others: readonly Omit<GlobalSearchTableData, 'columns'>[],
): { results: GlobalSearchResult[]; closest: boolean } {
  if (input.needle.length === 0) return { results: [], closest: false };
  const rows = input.scope === 'columns' ? [] : [...namedDisplayedRows(input), ...namedOtherRows(input, others)];
  const { items, closest } = searchList([...namedColumns(input), ...rows], input.needle, ({ searched }) => named(searched));
  const results = items.map(({ result }) => result);
  return {
    results: [
      ...results.filter(({ kind }) => kind === 'column').slice(0, MAX_COLUMN_RESULTS),
      ...results.filter(({ kind }) => kind !== 'column').slice(0, MAX_ROW_RESULTS),
    ],
    closest,
  };
}

export function buildGlobalSearchResults(input: GlobalSearchInput): GlobalSearchResult[] {
  if (input.needle.length === 0) return [];
  if (input.scope === 'columns') return columnResults(input);
  if (input.scope === 'all-tables') {
    return [...allTableColumnResults(input), ...displayedRowResults(input), ...allTableRowResults(input)];
  }
  if (input.scope === 'row-names') return [...displayedRowResults(input), ...allRowResults(input)];
  return [...columnResults(input), ...displayedRowResults(input), ...allRowResults(input)];
}
