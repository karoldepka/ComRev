import type { ApiTable, DataRow } from '../types/table';
import { backendFetch, REST_BASE } from './apiBase';
import { CLASSES_TABLE_ID } from './hardcodedClasses';
import type { QueuedChange } from './syncClient';
import { overlayTables } from './tableList';

/** One table asked for by its id: also one that is not in the reader's list (opened by a public link, say). */
export type OpenedTable = ApiTable & {
  /** Not so: a class that has no table, shown as one all the same. */
  registered: boolean;
  /** Only who may restore it is told of a deleted one. */
  when_deleted: string | null;
};

/** REST path of one table (also the key of its offline copy). */
export const openedTablePath = (tableId: string): string => `/tables/${encodeURIComponent(tableId)}`;

/** The table as the server has it; null: there is none, or it is not shared with whoever asks (it does not say which). */
export async function fetchLiveTable(tableId: string): Promise<OpenedTable | null> {
  const response = await backendFetch(`${REST_BASE}${openedTablePath(tableId)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Could not open the table (${response.status}): ${await response.text()}`);
  return response.json();
}

/** With what this device did and the server may not know yet: a class just made here has its table too. */
export function overlayOpenedTable(table: OpenedTable | null, tableId: string, queue: readonly QueuedChange[]): OpenedTable | null {
  // One deleted here is gone from the list; here it stays as it was read, until the server says so.
  if (table) return { ...table, ...overlayTables([table], queue)[0] };
  const made = queue.find((change) => change.kind === 'create_row' && change.data['table_id'] === CLASSES_TABLE_ID && change.data['id'] === tableId);
  if (!made) return null;
  const values = (made.data['values'] ?? {}) as DataRow;
  const title = typeof values['full_name'] === 'string' && values['full_name'] ? values['full_name'] : tableId;
  return { id: tableId, title, tagline: null, description: null, class_ids: [tableId], registered: false, when_deleted: null };
}
