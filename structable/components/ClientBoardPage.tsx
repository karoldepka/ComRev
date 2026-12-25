'use client';

import dynamic from 'next/dynamic';
import { LoadingLabel } from './Spinner';

// Client-only: the drawing library needs the browser, and the board's data is read in the browser anyway.
const ClientBoardPage = dynamic(() => import('./board/BoardPage'), {
  ssr: false,
  loading: () => <div className="table-loading-state"><LoadingLabel /></div>,
});

export default ClientBoardPage;
