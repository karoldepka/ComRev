import { useEffect, useState } from 'react';
import { FULL_NAME_COL_ID } from '../components/tree-table/columns';
import type { SearchScope } from '../components/tree-table/search';
import type { SyncClient } from '../services/syncClient';
import type { DataRow, PagedResponse } from '../types/table';
import { piecesLeftIntact } from '../utils/listSearch';
import logger from '../utils/logger';
import { problemOf } from '../utils/problems';
import { readRowsOf } from './useAllRowSearch';

/** The most names of one table that are read to compare, in pages as large as the server gives. */
const NAMES_PER_PAGE = 200;
const MOST_PAGES = 5;
/** All that is needed of a row: its name, and its classes for their icons. */
const NAME_FIELDS = 'full_name,classes';

export type NamesOfTable = { tableId: string; tableTitle: string; rows: DataRow[] };
export type ClosestRows = {
  /** No answer for this search yet. */
  loading: boolean;
  tables: NamesOfTable[];
};
type Answer = { scope: SearchScope; term: string; tables: NamesOfTable[] };
const NO_TABLES: NamesOfTable[] = [];

type Params = {
  api: SyncClient | null;
  /** Nothing fits `term` as typed. */
  enabled: boolean;
  term: string;
  scope: SearchScope;
  tableId: string;
  tableTitle: string;
  tables: readonly { id: string; title: string }[];
};

async function namesWithPieces(api: SyncClient, tableId: string, pieces: string[], mostPages: number): Promise<DataRow[]> {
  const read = (page: number): Promise<PagedResponse> => readRowsOf(api, tableId, new URLSearchParams({
    page: String(page), per_page: String(NAMES_PER_PAGE), select: NAME_FIELDS, [`${FULL_NAME_COL_ID}_like`]: pieces.join(','),
  }));
  const first = await read(1);
  const pages = Math.min(mostPages, Math.ceil(first.total / NAMES_PER_PAGE));
  const others = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) => read(index + 2)));
  return [first, ...others].flatMap(({ data }) => data);
}

/** The names of each table that has them; a table that can't be read is left out (and logged). */
async function namesInTables(api: SyncClient, targets: Params['tables'], pieces: string[], mostPages: number): Promise<NamesOfTable[]> {
  const answers = await Promise.allSettled(targets.map(({ id }) => namesWithPieces(api, id, pieces, mostPages)));
  return answers.flatMap((answer, index) => {
    const { id, title } = targets[index]!;
    if (answer.status === 'fulfilled') return [{ tableId: id, tableTitle: title || id, rows: answer.value }];
    logger.warn({ tableId: id, error: problemOf(answer.reason).reason }, 'search: could not read similar names');
    return [];
  });
}

/**
 * Rows, also those not loaded here, whose names may be what was meant by a mistyped `term`: the server finds the names
 * with a piece of it, the search then keeps the closest (components/tree-table/search.ts). An answer stays while it is
 * read again, so that the results never go away under the keyboard.
 */
export function useClosestRows({ api, enabled, term, scope, tableId, tableTitle, tables }: Params): ClosestRows {
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const pieces = piecesLeftIntact(term);
    const everywhere = scope === 'all-tables' && tables.length > 0;
    const targets = everywhere ? tables : [{ id: tableId, title: tableTitle }];
    let active = true;
    const read = !api || scope === 'columns' || pieces.length === 0
      ? Promise.resolve(NO_TABLES)
      : namesInTables(api, targets, pieces, everywhere ? 1 : MOST_PAGES);
    void read.then((found) => { if (active) setAnswer({ scope, term, tables: found }); });
    return () => { active = false; };
  }, [api, enabled, term, scope, tableId, tableTitle, tables]);

  const isAnswered = answer?.scope === scope && answer.term === term;
  return { loading: enabled && !isAnswered, tables: isAnswered ? answer.tables : NO_TABLES };
}
