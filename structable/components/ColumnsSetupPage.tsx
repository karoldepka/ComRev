'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import TableToolbar from './TableToolbar';
import TreeTable from './TreeTable';
import { columnsSetupTableId } from '../services/columnsSetup';
import { columnOwnerClasses } from './tree-table/newColumn';
import { getSyncClient, peekSyncClient } from '../services/syncClient';
import type { ApiTable } from '../types/table';
import logger from '../utils/logger';

export default function ColumnsSetupPage({ tableId }: { tableId: string }) {
  const router = useRouter();
  const [tables, setTables] = useState<ApiTable[]>(() => peekSyncClient()?.peekTables() ?? []);
  const [searchOpenRequest, setSearchOpenRequest] = useState(0);

  useEffect(() => {
    let liveShown = false;
    getSyncClient()
      .then((c) => c.cachedTables())
      .then((cached) => { if (cached && !liveShown) setTables(cached); })
      .catch((err: unknown) => logger.warn({ error: String(err) }, 'could not read the offline copy of the tables'));
    getSyncClient()
      .then((c) => c.fetchTables())
      .then((live) => { liveShown = true; setTables(live); })
      .catch((err: unknown) => toast.error(`Failed to load tables: ${err instanceof Error ? err.message : String(err)}`));
  }, []);

  const targetTable = tables.find((t) => t.id === tableId);
  const targetTitle = targetTable?.title || (tableId === 'tables' ? 'Tables' : tableId);
  const viewTitle = `Columns setup — ${targetTitle}`;
  const backHref = tableId === 'tables' ? '/' : `/t/${tableId}`;

  return (
    <>
      <TableToolbar
        tableId={tableId}
        title={viewTitle}
        tables={tables}
        backHref={backHref}
        backLabel={`Back to ${targetTitle}`}
        onOpenSearch={() => setSearchOpenRequest((request) => request + 1)}
        onShowAllTables={() => router.push('/')}
      />
      <div className="table-chat-layout">
        <div className="table-main">
          <TreeTable
            tableId={columnsSetupTableId(tableId)}
            columnsSetupForTableId={tableId}
            columnOwnerClasses={columnOwnerClasses(tables, tableId)}
            viewTitle={viewTitle}
            searchOpenRequest={searchOpenRequest}
          />
        </div>
      </div>
    </>
  );
}
