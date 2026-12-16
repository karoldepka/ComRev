import type { ReactNode } from 'react';
import TablePage from '../../components/ClientTablePage';

/** The list of tables. Here, not in the page, so it stays as it is while the node in the address (services/nodeAddress.ts) changes. */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <main className="page-shell">
      <TablePage tableId="tables" />
      {children}
    </main>
  );
}
