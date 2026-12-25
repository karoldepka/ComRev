'use client';

import { useState } from 'react';
import TableToolbar from './TableToolbar';
import TreeTable from './TreeTable';
import { columnsSetupTableId } from '../services/columnsSetup';
import { goTo } from '../services/goTo';
import { columnOwnerClasses } from './tree-table/newColumn';
import { useTableHere } from '../hooks/useTableHere';
import ClosedNotice from './ClosedNotice';
import { useSearchNavigation } from '../hooks/useSearchNavigation';

export default function ColumnsSetupPage({ tableId }: { tableId: string }) {
  const goToSearchTarget = useSearchNavigation();
  const { tables, table: targetTable, state } = useTableHere(tableId);
  const [searchOpenRequest, setSearchOpenRequest] = useState(0);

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
        onShowAllTables={() => goTo('/')}
      />
      <div className="table-chat-layout">
        <div className="table-main">
          {state !== 'open' ? <ClosedNotice what="table" /> : <TreeTable
            tableId={columnsSetupTableId(tableId)}
            searchTables={tables}
            onNavigateSearchTarget={goToSearchTarget}
            columnsSetupForTableId={tableId}
            columnOwnerClasses={columnOwnerClasses(tables, tableId)}
            viewClassIds={viewClassIds}
            childClassIds={childClassIds}
            viewTitle={viewTitle}
            searchOpenRequest={searchOpenRequest}
          />}
        </div>
      </div>
    </>
  );
}
