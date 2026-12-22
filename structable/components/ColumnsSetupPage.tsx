'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import TableToolbar from './TableToolbar';
import TreeTable from './TreeTable';
import { columnsSetupTableId } from '../services/columnsSetup';
import { columnOwnerClasses } from './tree-table/newColumn';
import { useTables } from '../hooks/useTables';
import { useSearchNavigation } from '../hooks/useSearchNavigation';

export default function ColumnsSetupPage({ tableId }: { tableId: string }) {
  const router = useRouter();
  const goToSearchTarget = useSearchNavigation();
  const [tables, setTables] = useTables();
  const [searchOpenRequest, setSearchOpenRequest] = useState(0);

  const targetTable = tables.find((t) => t.id === tableId);
  const targetTitle = targetTable?.title || (tableId === 'tables' ? 'Tables' : tableId);
  const viewClassIds = targetTable?.class_ids ?? [tableId];
  const childClassIds = targetTable?.view_options?.child_class_ids ?? viewClassIds;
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
            searchTables={tables}
            onNavigateSearchTarget={goToSearchTarget}
            columnsSetupForTableId={tableId}
            columnOwnerClasses={columnOwnerClasses(tables, tableId)}
            viewClassIds={viewClassIds}
            childClassIds={childClassIds}
            viewTitle={viewTitle}
            searchOpenRequest={searchOpenRequest}
          />
        </div>
      </div>
    </>
  );
}
