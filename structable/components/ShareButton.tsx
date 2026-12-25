'use client';

import { useState } from 'react';
import { Share2 } from 'lucide-react';
import { getSyncClient, type SyncClient } from '../services/syncClient';
import { showProblem } from './problemToast';
import ShareDialog from './ShareDialog';

type Props = {
  /** Table of the node; "tables" when a whole table is shared (row id = table id). */
  tableId: string;
  rowId: string;
  /** "table", "board". */
  what: string;
  name: string;
};

/** Next to a name: who has access to it, and sharing it with others. */
export default function ShareButton({ tableId, rowId, what, name }: Props) {
  /** Set while the dialog is open. */
  const [api, setApi] = useState<SyncClient | null>(null);
  const open = () => {
    getSyncClient().then(setApi).catch((error: unknown) => showProblem('Could not open sharing', error));
  };
  const label = `Share this ${what}`;
  return (
    <>
      <button type="button" className="table-search-button" aria-label={label} title={label} onClick={open}>
        <Share2 aria-hidden="true" size={15} strokeWidth={2} />
      </button>
      {api && <ShareDialog api={api} tableId={tableId} rowIds={[rowId]} subject={`“${name}”`} onClose={() => setApi(null)} />}
    </>
  );
}
