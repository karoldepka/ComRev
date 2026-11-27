/**
 * Minimal REST client for the Structable backend (backend_rs, port 3001).
 *
 * Kept free of runtime imports so Node scripts (e.g. scripts/mcon-structable.mjs)
 * can import this file directly via Node's built-in TypeScript type stripping.
 */

/** backend_rs's default REST address when running locally. */
export const LOCAL_STRUCTABLE_API_BASE = 'http://localhost:3001';

export type StructableRow = Record<string, unknown>;

export interface StructableColumnInput {
  title: string;
  description?: string;
  position_before?: string | null;
  position_after?: string | null;
  types?: string[];
  /** Storage kind: 'numeric' | 'text' | 'categorical' | 'boolean' (backend_rs defaults it to `types`). */
  data_types?: string[];
  /** Referenced table, for columns of type 'reference'. */
  ref_table_id?: string | null;
}

interface StructablePage {
  data: StructableRow[];
  total: number;
  /** Set by backend_rs when its stores disagree or a fan-out write partially failed. */
  errors?: string[];
}

/** backend_rs clamps per_page to this, so listing a whole table means paging. */
const MAX_ROWS_PER_PAGE = 200;

function isStructablePage(body: unknown): body is StructablePage {
  const page = body as Partial<StructablePage> | null;
  return !!page && Array.isArray(page.data) && typeof page.total === 'number';
}

async function requestJson(
  apiBase: string,
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const url = `${apiBase.replace(/\/$/, '')}${path}`;
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${url} failed: HTTP ${response.status} ${text.slice(0, 300)}`);
  }
  const storeErrors = response.headers.get('x-store-errors');
  if (storeErrors) console.warn(`${method} ${url} reported store errors:`, storeErrors);
  return text ? JSON.parse(text) : null;
}

/** Every non-deleted row of a table, following pagination. `sort` uses backend_rs syntax, e.g. "position:asc" or "when_created:desc". */
export async function fetchAllRows(
  apiBase: string,
  tableId: string,
  options: { sort?: string; signal?: AbortSignal } = {},
): Promise<StructableRow[]> {
  const rows: StructableRow[] = [];
  for (let page = 1; ; page++) {
    const params = new URLSearchParams({ page: String(page), per_page: String(MAX_ROWS_PER_PAGE) });
    if (options.sort) params.set('sort', options.sort);
    const path = `/tables/${encodeURIComponent(tableId)}/data-rows?${params}`;
    const body = await requestJson(apiBase, 'GET', path, undefined, options.signal);
    if (!isStructablePage(body)) {
      throw new Error(`GET ${path} returned an unexpected body: ${JSON.stringify(body).slice(0, 300)}`);
    }
    if (body.errors?.length) console.warn(`GET ${path} reported store errors:`, body.errors);
    rows.push(...body.data);
    if (body.data.length < MAX_ROWS_PER_PAGE || rows.length >= body.total) return rows;
  }
}

/** Idempotent: an existing table with this id is left as it is. */
export async function createTable(
  apiBase: string,
  table: { id: string; title: string; description?: string },
): Promise<void> {
  await requestJson(apiBase, 'POST', '/tables', table);
}

/** Insert-or-merge rows; each row needs an `id`, and every other field becomes a cell value. backend_rs creates missing columns. */
export async function upsertRows(apiBase: string, tableId: string, rows: StructableRow[]): Promise<void> {
  await requestJson(apiBase, 'POST', `/tables/${encodeURIComponent(tableId)}/rows/batch-upsert`, { rows });
}

/**
 * Write one cell. Relation fields (`classes`, `parent_child`) take an array of row ids and
 * replace the whole list; `position` takes a fractional-index key.
 */
export async function patchCell(apiBase: string, tableId: string, rowId: string, columnId: string, value: unknown): Promise<void> {
  await requestJson(
    apiBase,
    'PATCH',
    `/tables/${encodeURIComponent(tableId)}/rows/${encodeURIComponent(rowId)}/values`,
    { col_id: columnId, value },
  );
}

/** Insert-or-rename a class (a row of the `classes` table). */
export async function upsertClass(apiBase: string, rowClass: { id: string; name: string; color?: string }): Promise<void> {
  await requestJson(apiBase, 'POST', '/tables/classes/row-classes', rowClass);
}

/** Replace a class's superclasses (any number: multiple inheritance). */
export async function setSuperclasses(apiBase: string, classId: string, superclassIds: string[]): Promise<void> {
  await requestJson(apiBase, 'PUT', `/tables/classes/row-classes/${encodeURIComponent(classId)}/superclasses`, {
    superclass_ids: superclassIds,
  });
}

/** Insert-or-update a column definition with a human-readable id. */
export async function upsertColumn(
  apiBase: string,
  tableId: string,
  columnId: string,
  column: StructableColumnInput,
): Promise<void> {
  await requestJson(apiBase, 'POST', `/tables/${encodeURIComponent(tableId)}/custom-columns`, {
    id: columnId,
    ...column,
  });
}
