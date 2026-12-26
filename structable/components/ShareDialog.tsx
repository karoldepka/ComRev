'use client';

import DialogCloseButton from './ui/DialogCloseButton';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { useNodeSharing } from '../hooks/useNodeSharing';
import { useOnline } from '../hooks/useOnline';
import {
  accessLabel,
  broughtInSplit,
  changesOffered,
  givenBy,
  PUBLIC_PRINCIPAL,
  principalLabel,
  seedSharing,
  sharedLink,
  shareEmailLink,
  TABLES_REGISTRY,
  type AskRefusal,
  type GivenAccess,
  type NodeSharing,
  type SharedGrant,
} from '../services/sharing';
import { accessOfNode, shareUpToOfTable, useAccessVersion } from '../services/knownAccess';
import { DEFAULT_SETTINGS, settings$ } from '../services/settings';
import type { SyncClient } from '../services/syncClient';
import { copyLink } from '../utils/copyLink';
import logger from '../utils/logger';
import AddPeople from './share/AddPeople';
import BroughtIn, { type LeftBehind } from './share/BroughtIn';
import PeopleWithAccess from './share/PeopleWithAccess';
import PublicAccess from './share/PublicAccess';
import { LoadingLabel } from './Spinner';

type Props = {
  api: SyncClient;
  /** Table of the nodes; "tables" when sharing whole tables (row ids = table ids). */
  tableId: string;
  /** Scope the grants are recorded under, when it differs from the table (sharing an attribute: the columns scope). */
  grantTableId?: string;
  rowIds: string[];
  /** What is being shared, in words ('"Plan"', '3 nodes'). */
  subject: string;
  onClose: () => void;
};

/** Someone it is not shared with yet. */
const SOMEONE_NEW = 'email:someone.new@example.com';

/** Opens the email app with a message (the user reviews and sends it there). */
const openEmail = (mailto: string) => { window.location.href = mailto; };

/**
 * Share one or several nodes (and everything under them), or tables: people by email, each with what they may do, and
 * anyone with the link. It offers what the server would take (the same rule: SyncClient.grantRefusal). Changes are
 * queued like every other change, so sharing works offline; the list shows them at once. On phones it is a bottom sheet.
 */
export default function ShareDialog({ api, tableId, grantTableId, rowIds, subject, onClose }: Props) {
  const single = rowIds.length === 1 ? rowIds[0] : null;
  const { sharing, loadError, applyLocally } = useNodeSharing(api, grantTableId ?? tableId, single);
  const online = useOnline();
  const { shareNotifyByEmail } = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const link = typeof window === 'undefined' ? '' : sharedLink(tableId, rowIds, window.location);
  const ask: AskRefusal = useCallback((change) => api.grantRefusal(change), [api]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const loading = Boolean(single) && !sharing && !loadError;
  // Before who has access is read (several nodes, or no copy offline) the dialog goes by the level already
  // known of what is shared, so it does not offer an owner's choices to a viewer.
  useAccessVersion();
  const seeded = seedSharing(
    rowIds.map((rowId) => accessOfNode(tableId, rowId)),
    tableId === TABLES_REGISTRY
      ? rowIds.map((rowId) => shareUpToOfTable(rowId)).find((shareUpTo) => shareUpTo !== undefined)
      : shareUpToOfTable(tableId),
  );
  const known: NodeSharing = sharing ?? seeded;
  const givable = loading ? [] : changesOffered(known, SOMEONE_NEW, ask).offered;
  const forEveryone = loading ? [] : changesOffered(known, PUBLIC_PRINCIPAL, ask).offered;
  const direct = known.grants.filter((grant) => !grant.inherited);
  const inherited = known.grants.filter((grant) => grant.inherited);
  const publicGrant = direct.find((grant) => grant.principal === PUBLIC_PRINCIPAL);
  /** Whom the person whose access was just taken away had brought in: they still have theirs. */
  const [leftBehind, setLeftBehind] = useState<LeftBehind | null>(null);

  /** Queue the grant for every node and show it at once. */
  const setGrant = (principal: string, given: GivenAccess | null) => {
    for (const rowId of rowIds) {
      api.setNodeGrant(tableId, rowId, principal, given)
        .catch((error: unknown) => logger.error({ error: String(error), tableId, rowId, principal }, 'share: could not queue the change'));
    }
    applyLocally(principal, given);
  };

  /** Of someone with access: another one, or none any more (then it is asked about those they brought in). */
  const changePerson = (principal: string, given: GivenAccess | null) => {
    const isMe = known.me.includes(principal);
    // Whom they brought in keep theirs; all of them are named, also those whose access cannot be taken away here.
    const brought = given || isMe
      ? { removable: [], staying: [] }
      : broughtInSplit(known.grants, principal, (grant) => changesOffered(known, grant.principal, ask).removable);
    const email = known.grants.find((grant) => grant.principal === principal)?.email;
    const anyone = brought.removable.length + brought.staying.length > 0;
    setLeftBehind(anyone ? { by: principalLabel(principal, email), people: brought.removable, staying: brought.staying } : null);
    setGrant(principal, given);
  };

  const addPeople = (principals: string[], emails: string[], given: GivenAccess) => {
    principals.forEach((principal) => setGrant(principal, given));
    if (shareNotifyByEmail) openEmail(shareEmailLink(emails, subject, given.level, link));
  };

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="dialog-backdrop share-backdrop" onMouseDown={onClose}>
      <div className="dialog share-dialog" role="dialog" aria-modal="true" aria-label={`Share ${subject}`} onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Share {subject}</h2>
        <p className="dialog-context">
          {tableId === TABLES_REGISTRY
            ? 'Everyone you add sees the whole table: every node of its classes.'
            : 'Everyone you add also sees everything under it, including what is added later.'}
        </p>
        {!online && <p className="share-notice">Offline: changes are kept on this device and shared when you are back online.</p>}
        {online && loadError && <p className="share-notice">Who has access can’t be shown right now. You can still share; it is sent when the server answers.</p>}
        {!loading && givable.length === 0 && known.my_level !== 'owner' && <p className="share-notice">{whyNotShared(known)}</p>}

        <AddPeople offered={givable} notify={shareNotifyByEmail} onAdd={addPeople} />

        <div className="share-people" aria-busy={loading}>
          {loading && <p className="share-meta"><LoadingLabel label="Loading who has access…" /></p>}
          <PeopleWithAccess
            people={direct.filter((grant) => grant.principal !== PUBLIC_PRINCIPAL)}
            sharing={known}
            ask={ask}
            onChange={changePerson}
            onEmail={(grant) => openEmail(shareEmailLink([principalLabel(grant.principal)], subject, grant.level, link))}
          />
          {leftBehind && (
            <BroughtIn
              {...leftBehind}
              onRemove={() => {
                leftBehind.people.forEach((grant) => setGrant(grant.principal, null));
                setLeftBehind(null);
              }}
              onKeep={() => setLeftBehind(null)}
            />
          )}
        </div>

        <PublicAccess
          api={api}
          tableId={tableId}
          rowIds={rowIds}
          value={publicGrant ? givenBy(publicGrant) : null}
          offered={forEveryone}
          loading={loading}
          onChange={(given) => setGrant(PUBLIC_PRINCIPAL, given)}
        />

        {inherited.length > 0 && <InheritedAccess grants={inherited} me={known.me} ofTable={tableId === TABLES_REGISTRY} />}

        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary share-copy-link" onClick={() => void copyLink(link)}>Copy link</button>
          <button
            type="button"
            className="dialog-btn-secondary"
            title="Opens your email app with the link; you choose who gets it"
            onClick={() => openEmail(shareEmailLink([], subject, publicGrant?.level ?? 'view', link))}
          >Email link</button>
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Why someone can't share it, and what they see here. */
const whyNotShared = ({ my_level: myLevel }: NodeSharing): string => (myLevel === 'edit'
  ? 'You can edit this, but not share it. Its admins and owners can.'
  : 'Sharing this is up to its admins and owners.');

/** Access that comes from a node above, or from a table. */
function InheritedAccess({ grants, me, ofTable }: { grants: readonly SharedGrant[]; me: readonly string[]; ofTable: boolean }) {
  return (
    <details className="share-inherited">
      <summary>{grants.length} more through {ofTable ? 'a table above' : 'the nodes above or the table'}</summary>
      <ul className="share-list">
        {grants.map((grant) => (
          <li key={`${grant.table_id}/${grant.row_id}/${grant.principal}`} className="share-item">
            <span className="share-who">{principalLabel(grant.principal, grant.email)}{me.includes(grant.principal) && <span className="share-meta"> (you)</span>}</span>
            <span className="share-meta">{accessLabel(givenBy(grant))} · via {viaLabel(ofTable, grant)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Where an inherited grant comes from, as seen from what is shared. */
function viaLabel(ofTable: boolean, grant: SharedGrant): string {
  if (ofTable) return 'a table above';
  return grant.table_id === TABLES_REGISTRY ? 'the table' : 'a node above';
}
