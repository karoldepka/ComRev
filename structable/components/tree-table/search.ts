import { rowVal } from '../../utils/rowVal';
import { plainText } from '../../utils/richText';
import type { DataRow } from '../../types/table';
import { FULL_NAME_COL_ID, rowClassIds, type Column, type TreeRow } from './columns';

const MAX_COLUMN_RESULTS = 8;
const MAX_ROW_RESULTS = 16;

export type GlobalSearchResult =
  | {
      id: string;
      kind: 'column';
      columnId: string;
      title: string;
      detail: string;
      hidden: boolean;
    }
  | {
      id: string;
      kind: 'displayed-row';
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
      rowId: string;
      classIds: string[];
      columnId: string | null;
      title: string;
      detail: string;
    };

/** What the global search looks at: everything, only column names, or only rows' Full Name. */
export type SearchScope = 'all' | 'columns' | 'row-names';

export const SEARCH_SCOPES: { scope: SearchScope; label: string; placeholder: string }[] = [
  { scope: 'all', label: 'All', placeholder: 'Search columns and rows' },
  { scope: 'columns', label: 'Column names', placeholder: 'Search column names' },
  { scope: 'row-names', label: 'Row names', placeholder: 'Search row Full Names' },
];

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
  cellSearchValue: (row: DataRow, col: Column) => unknown;
};

function columnResults({ needle, allLeafColumns, hiddenColumnIds }: GlobalSearchInput): GlobalSearchResult[] {
  return allLeafColumns
    .filter((col) => `${col.label} ${col.id}`.toLowerCase().includes(needle))
    .slice(0, MAX_COLUMN_RESULTS)
    .map((col) => ({
      id: `column:${col.id}`,
      kind: 'column' as const,
      columnId: col.id,
      title: col.label,
      detail: hiddenColumnIds.has(col.id) ? 'Column hidden' : 'Column',
      hidden: hiddenColumnIds.has(col.id),
    }));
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
  return input.scope === 'row-names' ? input.allLeafColumns.filter((col) => col.id === FULL_NAME_COL_ID) : columns;
}

function displayedRowResults(input: GlobalSearchInput): GlobalSearchResult[] {
  const results: GlobalSearchResult[] = [];
  const columns = searchedColumns(input, input.visibleLeafColumns);
  input.treeRows.forEach(({ row, rowId }, rowIndex) => {
    if (!rowId || results.length >= MAX_ROW_RESULTS) return;
    const match = firstMatch(row, columns, input);
    if (!match) return;
    results.push({
      id: `displayed:${rowId}:${match.col.id}`,
      kind: 'displayed-row',
      rowIndex,
      rowId,
      classIds: rowClassIds(row),
      columnId: match.col.id,
      title: rowTitle(row),
      detail: matchDetail(match, input.needle),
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

export function buildGlobalSearchResults(input: GlobalSearchInput): GlobalSearchResult[] {
  if (input.needle.length === 0) return [];
  if (input.scope === 'columns') return columnResults(input);
  if (input.scope === 'row-names') return [...displayedRowResults(input), ...allRowResults(input)];
  return [...columnResults(input), ...displayedRowResults(input), ...allRowResults(input)];
}
