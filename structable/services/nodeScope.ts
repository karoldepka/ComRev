import { COLUMNS_SCOPE } from '../types/table';

/** The table that lists the tables: its rows are tables. */
export const TABLES_TABLE_ID = 'tables';
const NODES_SCOPE = 'nodes';

/**
 * Where the rows of a view live (as the server's node_scope): the registry of tables, the columns, or the one
 * store of nodes every other table is a view of. A node changed in one view is changed in all of its scope.
 */
export function nodeScope(tableId: string): string {
  return tableId === TABLES_TABLE_ID || tableId === COLUMNS_SCOPE ? tableId : NODES_SCOPE;
}
