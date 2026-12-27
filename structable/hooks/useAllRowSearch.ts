import { useEffect, useState } from 'react';
import type { SyncClient } from '../services/syncClient';
import { fetchColumnsSetupData, parseColumnsSetupTableId, queryColumnsSetupRows } from '../services/columnsSetup';
import type { StoredSort } from '../services/localStore';
import type { ApiCustomColumn, ApiTable, DataRow, PagedResponse } from '../types/table';
import {
  columnsFromMetadata,
  deriveColumns,
  FULL_NAME_COL_ID,
  getLeafColumns,
  PARENT_CHILD_FIELD_ID,
  sortParam,
  type Column,
} from '../components/tree-table/columns';
import { POSITION_FIELD } from '../services/rowOrder';
import { problemOf } from '../utils/problems';
import type { GlobalSearchTableData, SearchScope } from '../components/tree-table/search';

const MAX_ROWS = 20;

export type AllRowSearchState = {
  query: string;
  loading: boolean;
  rows: DataRow[];
  total: number;
  error: string | null;
  tables: GlobalSearchTableData[];
};

type Params = {
  api: SyncClient | null;
  enabled: boolean;
  term: string;
  /** 'columns' needs no row query; 'row-names' matches Full Name only (backend `<column>_like` filter). */
  scope: SearchScope;
  tableId: string;
  tableTitle: string;
  tables: ApiTable[];
  filters: Record<string, string>;
  sort: StoredSort;
  customColumns: ApiCustomColumn[];
};

/** The rows of a table that `params` ask for; the columns setup's rows are the table's columns, made here. */
export function readRowsOf(api: SyncClient, tableId: string, params: URLSearchParams): Promise<PagedResponse> {
  const setupTargetId = parseColumnsSetupTableId(tableId);
  return setupTargetId
    ? fetchColumnsSetupData(api, setupTargetId).then(({ rows }) => queryColumnsSetupRows(rows, params))
    : api.fetchDataRows(tableId, params);
}

/** Server-side search across all rows of the table (not just the loaded page). Pass an already-debounced `term`. */
export function useAllRowSearch({ api, enabled, term, scope, tableId, tableTitle, tables, filters, sort, customColumns }: Params): AllRowSearchState {
  const [state, setState] = useState<AllRowSearchState>({ query: '', loading: false, rows: [], total: 0, error: null, tables: [] });

  useEffect(() => {
    if (!api || !enabled || term.length === 0 || scope === 'columns') {
      setState({ query: term, loading: false, rows: [], total: 0, error: null, tables: [] });
      return;
    }

    let active = true;
    setState((prev) => ({
      query: term,
      loading: prev.query !== term || prev.loading,
      rows: prev.query === term ? prev.rows : [],
      total: prev.query === term ? prev.total : 0,
      error: null,
      tables: prev.query === term ? prev.tables : [],
    }));

    if (scope === 'all-tables') {
      const targets = tables.length > 0 ? tables : [{ id: tableId, title: tableTitle, tagline: null, description: null }];
      const loadAllTables = async () => {
        const failures: string[] = [];
        const searchedTables = await Promise.all(targets.map(async (table) => {
          const columnsPromise = table.id === tableId
            ? Promise.resolve(customColumns)
            : api.fetchCustomColumns(table.id);
          const params = new URLSearchParams({ page: '1', per_page: String(MAX_ROWS), q: term });
          const rowsPromise = api.fetchDataRows(table.id, params);
          const [columnResult, rowsResult] = await Promise.allSettled([columnsPromise, rowsPromise]);
          const loadedColumns = columnResult.status === 'fulfilled' ? columnResult.value : [];
          const rows = rowsResult.status === 'fulfilled' ? rowsResult.value.data : [];
          if (columnResult.status === 'rejected') failures.push(`${table.title}: columns: ${problemOf(columnResult.reason).reason}`);
          if (rowsResult.status === 'rejected') failures.push(`${table.title}: rows: ${problemOf(rowsResult.reason).reason}`);
          const columnTree = loadedColumns.length > 0
            ? columnsFromMetadata(loadedColumns)
            : rows[0] ? deriveColumns(rows[0]) : [];
          const columns: Column[] = getLeafColumns(columnTree)
            .filter((column) => column.id !== PARENT_CHILD_FIELD_ID && column.id !== POSITION_FIELD);
          return {
            tableId: table.id,
            tableTitle: table.title || table.id,
            columns,
            rows,
          };
        }));
        if (active) {
          setState({
            query: term,
            loading: false,
            rows: [],
            total: searchedTables.reduce((sum, table) => sum + table.rows.length, 0),
            error: failures.length > 0 ? `Some tables could not be searched: ${failures.join('; ')}` : null,
            tables: searchedTables,
          });
        }
      };
      void loadAllTables().catch((err: unknown) => {
        if (active) setState({ query: term, loading: false, rows: [], total: 0, error: problemOf(err).reason, tables: [] });
      });
      return () => {
        active = false;
      };
    }

    const params = new URLSearchParams({ page: '1', per_page: String(MAX_ROWS) });
    Object.entries(filters).forEach(([key, value]) => {
      if (key !== 'q') params.set(key, value);
    });
    if (scope === 'row-names') params.set(`${FULL_NAME_COL_ID}_like`, term);
    else params.set('q', term);
    params.set('sort', sortParam(sort, customColumns));

    readRowsOf(api, tableId, params)
      .then((payload) => {
        if (active) setState({ query: term, loading: false, rows: payload.data, total: payload.total, error: null, tables: [] });
      })
      .catch((err: unknown) => {
        if (active) setState({ query: term, loading: false, rows: [], total: 0, error: problemOf(err).reason, tables: [] });
      });

    return () => {
      active = false;
    };
  }, [api, enabled, term, scope, sort, tableId, tableTitle, tables, customColumns, filters]);

  return state;
}
