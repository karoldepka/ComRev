/**
 * The server's row query (filters, sort, page: backend_rs RowQuery) answered from rows in memory, so a view can
 * show at once from this tab's copy while the server's answer is on its way.
 */
import type { DataRow, PagedResponse } from '../types/table';
import { sortByPosition, POSITION_FIELD } from './rowOrder';
import { rowVal } from '../utils/rowVal';
import { referenceIds } from '../components/tree-table/columns';

/** What a filter needs to know of a column: where its value is and of what type. */
export type QueryColumn = { id: string; types?: string[] | null; source_path?: string[] | null };

/** Query params that are not filters. */
const NOT_FILTERS = new Set(['sort', 'page', 'per_page', 'deleted', 'read_timeout_secs']);
/** Fields the server's text search (q) always looks in, besides text columns. */
const SEARCHED_FIELDS = ['full_name', 'name', 'title', 'description'];

const lower = (value: unknown) => (value == null ? '' : String(value)).toLowerCase();
const listOf = (raw: string) => raw.split(',').map((part) => part.trim()).filter(Boolean);
const numberOf = (value: unknown) => (typeof value === 'number' ? value : value == null || value === '' ? Number.NaN : Number(value));

/** One filter as a test of a row; null when this filter can't be checked here (then only the server answers). */
function filterTest(key: string, raw: string, columns: Map<string, QueryColumn>): ((row: DataRow) => boolean) | null {
  const valueOf = (columnId: string) => (row: DataRow) => rowVal(row, columnId, columns.get(columnId)?.source_path);
  if (key === 'q') {
    const text = raw.trim().toLowerCase();
    const textColumns = [...columns.values()].filter((column) => column.types?.some((type) => type === 'text' || type === 'string'));
    return (row) => [...SEARCHED_FIELDS.map((field) => row[field]), ...textColumns.map((column) => valueOf(column.id)(row))]
      .some((value) => lower(value).includes(text));
  }
  const bound = key.match(/^(.+)_(min|max)$/);
  if (bound) {
    const [, columnId, side] = bound; const limit = Number(raw); const read = valueOf(columnId!);
    if (!Number.isFinite(limit)) return () => true;
    return (row) => { const value = numberOf(read(row)); return Number.isFinite(value) && (side === 'min' ? value >= limit : value <= limit); };
  }
  const like = key.match(/^(.+)_like$/);
  if (like) {
    const parts = listOf(raw).map((part) => part.toLowerCase()); const read = valueOf(like[1]!);
    // A list column: one of its items; otherwise its text. Any of the comma-separated parts, any case.
    return (row) => { const value = read(row); const texts = Array.isArray(value) ? value.map(lower) : [lower(value)]; return texts.some((text) => parts.some((part) => text.includes(part))); };
  }
  if (/_(after|before)$/.test(key)) return null;
  const wanted = new Set(listOf(raw));
  if (wanted.size === 0) return () => true;
  const read = valueOf(key);
  const types = columns.get(key)?.types ?? [];
  // A list (several references, tags) matches when one of its items is wanted; a reference may hold one id or a list.
  if (types.includes('array') || types.includes('reference')) return (row) => referenceIds(read(row)).some((id) => wanted.has(id));
  return (row) => { const value = read(row); return value != null && wanted.has(String(value)); };
}

/** The rows that match every filter of `params`, as the server would; null when one can't be checked here. */
export function filterRowsLocally(rows: DataRow[], params: URLSearchParams, columns: QueryColumn[]): DataRow[] | null {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const tests: ((row: DataRow) => boolean)[] = [];
  for (const [key, raw] of params) {
    if (NOT_FILTERS.has(key) || raw.trim() === '') continue;
    const test = filterTest(key, raw, byId);
    if (!test) return null;
    tests.push(test);
  }
  return rows.filter((row) => tests.every((test) => test(row)));
}

type SortLevel = { col: string; dir: 1 | -1 };

/** The levels of a `sort` param, first first: `col:dir[:type]`, comma-separated (as backend_rs reads it). */
export function sortLevelsOf(param: string | null): SortLevel[] {
  const levels = (param ?? '').split(',').flatMap((part): SortLevel[] => {
    const [col, dir] = part.trim().split(':');
    return col ? [{ col, dir: dir === 'asc' ? 1 : -1 }] : [];
  });
  return levels.length > 0 ? levels : [{ col: POSITION_FIELD, dir: 1 }];
}

/** Two values of a column in ascending order; empty ones last whatever the direction (NULLS LAST, as on the server). */
function compareValues(av: unknown, bv: unknown, dir: 1 | -1): number {
  if (av == null && bv == null) return 0;
  if (av == null) return 1;
  if (bv == null) return -1;
  if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
  if (typeof av === 'boolean' && typeof bv === 'boolean') return (Number(av) - Number(bv)) * dir;
  return String(av).localeCompare(String(bv), undefined, { numeric: true }) * dir;
}

/** `rows` in the order of `params`' sort (each level breaking the ties of the one before), and the page it asks for. */
export function pageRowsLocally(rows: DataRow[], params: URLSearchParams): PagedResponse {
  const levels = sortLevelsOf(params.get('sort'));
  const sorted = levels.length === 1 && levels[0].col === POSITION_FIELD && levels[0].dir === 1
    ? sortByPosition(rows)
    : [...rows].sort((a, b) => {
        for (const { col, dir } of levels) {
          const order = compareValues(a[col], b[col], dir);
          if (order !== 0) return order;
        }
        return 0;
      });
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);
  const perPage = Math.max(1, Number(params.get('per_page') ?? 50) || 50);
  const start = (page - 1) * perPage;
  return { data: sorted.slice(start, start + perPage), total: sorted.length, page, per_page: perPage };
}
