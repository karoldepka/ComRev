/**
 * What the filters of a view leave out, so that rows missing on screen never look lost: how many rows the view has
 * without them, and the row its address points to when it is one of those left out (a link copied from a filtered view
 * names both). Shown under the rows (components/tree-table/LeftOutRows.tsx).
 */
import type { DataRow, PagedResponse } from '../types/table';
import type { Filters } from '../utils/columnFilters';
import { filterRowsLocally, type QueryColumn } from './localRowQuery';

export type LeftOutRows = {
  /** How many rows the view has without its filters. */
  rowCount: number;
  /** The row the address points to, when the filters leave it out. */
  linkedRow?: DataRow;
};

/** What a view's filters leave out, with the filters and the number of rows kept that it was told for. */
export type LeftOutAnswer = {
  /** 'unknown': it can't be told now (offline, and not every row is on this device). */
  leftOut: LeftOutRows | 'unknown';
  filters: Filters;
  keptCount: number;
};

/** Tells how many rows pass these filters, and gives the first of them. */
export type AskRows = (filters: Filters) => Promise<{ total: number; first?: DataRow }>;

export async function findLeftOutRows(ask: AskRows, filters: Filters, linkedRowId: string | null): Promise<LeftOutRows> {
  const [all, linked, kept] = await Promise.all([
    ask({}),
    linkedRowId === null ? undefined : ask({ id: linkedRowId }),
    linkedRowId === null ? undefined : ask({ ...filters, id: linkedRowId }),
  ]);
  return { rowCount: all.total, linkedRow: kept?.total === 0 ? linked?.first : undefined };
}

/** Answered from `rowsHere` when this tab has every row and can check the filters itself, else by the server. */
export function askRows(
  rowsHere: () => DataRow[] | undefined,
  columns: QueryColumn[],
  askServer: (params: URLSearchParams) => Promise<PagedResponse>,
): AskRows {
  return async (filters) => {
    const rows = rowsHere();
    const kept = rows && filterRowsLocally(rows, new URLSearchParams(filters), columns);
    if (kept) return { total: kept.length, first: kept[0] };
    const { total, data } = await askServer(new URLSearchParams({ ...filters, page: '1', per_page: '1', select: 'full_name' }));
    return { total, first: data[0] };
  };
}
