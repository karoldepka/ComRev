'use client';

import { usePathname } from 'next/navigation';
import { pageAt } from '../services/nodeAddress';
import NewBoardPage from './board/NewBoardPage';
import ClientBoardPage from './ClientBoardPage';
import ClientColumnsSetupPage from './ClientColumnsSetupPage';
import ClientTablePage from './ClientTablePage';

/**
 * The page of the address in the browser: a table, its columns or a whiteboard. It asks the server for no page, only for
 * its data: one page leads to another at once (services/goTo.ts), and offline any of them opens from the copy of any
 * other (public/sw.js), also one never opened on this device, such as that of a table just made.
 */
export default function PageAtAddress() {
  const page = pageAt(usePathname());
  if (page?.kind === 'new-board') return <NewBoardPage />;
  if (page?.kind === 'board') return <ClientBoardPage key={page.id} boardId={page.id} />;
  if (!page) return null;
  const TablePage = page.kind === 'columns' ? ClientColumnsSetupPage : ClientTablePage;
  return <main className="page-shell"><TablePage key={`${page.kind}/${page.id}`} tableId={page.id} /></main>;
}
