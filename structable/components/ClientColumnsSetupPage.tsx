'use client';

import dynamic from 'next/dynamic';

const ClientColumnsSetupPage = dynamic(() => import('./ColumnsSetupPage'), { ssr: false });

export default ClientColumnsSetupPage;
