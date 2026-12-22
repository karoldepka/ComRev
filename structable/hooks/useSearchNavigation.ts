import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { FULL_NAME_COL_ID, TABLES_TABLE_PATH } from '../components/tree-table/columns';
import type { GlobalSearchTarget } from '../components/tree-table/search';
import { localStore } from '../services/localStore';
import { itemHref, tablePath } from '../services/nodeAddress';

/** The address of what the search found in another table: the node opened, its cell, or the column. */
function addressOf({ tableId, rowId, columnId, opensNode }: GlobalSearchTarget): string {
  if (rowId && opensNode) return itemHref(tableId, rowId);
  const page = tableId === 'tables' ? TABLES_TABLE_PATH : tablePath(tableId);
  return rowId
    ? `${page}#${encodeURIComponent(rowId)}--${encodeURIComponent(columnId ?? FULL_NAME_COL_ID)}`
    : `${page}#column:${encodeURIComponent(columnId ?? '')}`;
}

/** Goes to what the search found in another table; a match is shown among that table's rows that match too. */
export function useSearchNavigation(): (target: GlobalSearchTarget) => void {
  const router = useRouter();
  return useCallback((target) => {
    if (target.rowId && !target.opensNode) localStore.setFilters(target.tableId, { q: target.query });
    router.push(addressOf(target));
  }, [router]);
}
