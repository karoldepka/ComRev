import type { ReactNode } from 'react';
import ColumnsSetupPage from '../../../../components/ClientColumnsSetupPage';

/** A table's columns. Here, not in the page, so it stays as it is while the node in the address (services/nodeAddress.ts) changes. */
export default async function Layout({ params, children }: { params: Promise<{ tableId: string }>; children: ReactNode }) {
  const { tableId } = await params;
  return (
    <main className="page-shell">
      <ColumnsSetupPage tableId={tableId} />
      {children}
    </main>
  );
}
