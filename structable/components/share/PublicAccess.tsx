'use client';

import { useState } from 'react';
import { Globe } from 'lucide-react';
import { allows } from '../../services/access';
import { isPublicIncrease, TABLES_REGISTRY, type GivenAccess } from '../../services/sharing';
import type { SyncClient } from '../../services/syncClient';
import { LoadingLabel } from '../Spinner';
import AccessSelect from './AccessSelect';
import { useWhatIsShown, type WhatIsShown } from './useWhatIsShown';

type Props = {
  api: SyncClient;
  /** "tables" when whole tables are shared (row ids = table ids). */
  tableId: string;
  rowIds: string[];
  value: GivenAccess | null;
  offered: readonly GivenAccess[];
  loading: boolean;
  onChange: (given: GivenAccess | null) => void;
};

/** What anyone with the link may do. Opening it up says first what becomes visible, and to whom. */
export default function PublicAccess({ api, tableId, rowIds, value, offered, loading, onChange }: Props) {
  /** The access chosen, until it is confirmed. */
  const [asking, setAsking] = useState<GivenAccess | null>(null);
  const choose = (given: GivenAccess | null) => {
    // Opening it up, and opening it wider than it already is, says first what becomes visible.
    if (isPublicIncrease(value, given)) setAsking(given);
    else {
      setAsking(null);
      onChange(given);
    }
  };
  return (
    <div className="share-public">
      <div className="share-general">
        <span className="share-who"><Globe size={15} aria-hidden className="share-globe" />Anyone with the link, signed in or not</span>
        <AccessSelect
          value={asking ?? value}
          offered={offered}
          disabled={offered.length === 0 && !value}
          removable
          noneLabel={loading ? '…' : 'No access'}
          label="Access of anyone with the link"
          onChange={choose}
        />
      </div>
      {asking && (
        <PublicPreview
          api={api}
          tableId={tableId === TABLES_REGISTRY && rowIds.length === 1 ? rowIds[0] : null}
          several={rowIds.length > 1}
          given={asking}
          alreadyOpen={value !== null}
          onConfirm={() => { setAsking(null); onChange(asking); }}
          onCancel={() => setAsking(null)}
        />
      )}
    </div>
  );
}

function PublicPreview({ api, tableId, several, given, alreadyOpen, onConfirm, onCancel }: {
  api: SyncClient;
  /** The table opened up; null: nodes (or several tables). */
  tableId: string | null;
  several: boolean;
  given: GivenAccess;
  /** Anyone with the link may already do something: this widens it. */
  alreadyOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const shown = useWhatIsShown(api, tableId);
  return (
    <div className="share-preview" role="group" aria-label="What becomes visible">
      <p className="share-preview-heading">Anyone who gets the link will see:</p>
      {tableId === null && <p>{several ? 'these nodes' : 'this node'}, everything under {several ? 'them' : 'it'}, and what is added there later.</p>}
      {tableId !== null && shown === undefined && <p className="share-meta"><LoadingLabel label="Counting…" /></p>}
      {tableId !== null && shown === null && <p>every node of the table and all its columns, also the hidden ones. (How many can’t be counted right now.)</p>}
      {shown && <ShownList shown={shown} />}
      <p className="share-meta">
        {allows(given.level, 'comment') ? 'Notes and comments are shown too.' : 'Notes are shown too; comments are not.'} Private notes stay private.
        {allows(given.level, 'edit') && ' They can also change and delete everything in it, and see its history.'}
      </p>
      <div className="share-preview-actions">
        <button type="button" className="dialog-btn-primary" onClick={onConfirm}>
          {alreadyOpen ? 'Give anyone with the link more' : 'Open to anyone with the link'}
        </button>
        <button type="button" className="dialog-btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en')} ${count === 1 ? one : many}`;

function ShownList({ shown }: { shown: WhatIsShown }) {
  return (
    <ul className="share-preview-list">
      <li>{plural(shown.nodeCount, 'node')}: every one of its classes, wherever it stands, and those added later</li>
      <li>
        {plural(shown.columns.length, 'column')}: <span className="share-meta">{shown.columns.join(', ')}</span>
      </li>
      {shown.hiddenColumns.length > 0 && (
        <li>among them {plural(shown.hiddenColumns.length, 'column')} you have hidden: <span className="share-meta">{shown.hiddenColumns.join(', ')}</span></li>
      )}
      {shown.tablesUnder.length > 0 && (
        <li>{plural(shown.tablesUnder.length, 'table')} under it: <span className="share-meta">{shown.tablesUnder.join(', ')}</span></li>
      )}
    </ul>
  );
}
