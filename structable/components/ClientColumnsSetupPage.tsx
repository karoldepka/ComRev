'use client';

import dynamic from 'next/dynamic';
import { LoadingLabel } from './Spinner';

const ClientColumnsSetupPage = dynamic(() => import('./ColumnsSetupPage'), {
  ssr: false,
  loading: () => <div className="table-loading-state"><LoadingLabel /></div>,
});

export default ClientColumnsSetupPage;
