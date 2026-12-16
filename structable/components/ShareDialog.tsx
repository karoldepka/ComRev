'use client';

import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { useNodeSharing } from '../hooks/useNodeSharing';
import { useOnline } from '../hooks/useOnline';
import {
  ACCESS_LEVEL_LABELS,
  ACCESS_LEVELS,
  emailPrincipal,
  emailsIn,
  isEmail,
  PUBLIC_PRINCIPAL,
  principalLabel,
  rankOf,
  sharedLink,
  shareEmailLink,
  TABLES_REGISTRY,
  type AccessLevel,
  type NodeSharing,
  type SharedGrant,
} from '../services/sharing';
import { DEFAULT_SETTINGS, settings$, updateSetting } from '../services/settings';
import type { SyncClient } from '../services/syncClient';
import logger from '../utils/logger';
import { LoadingLabel } from './Spinner';

type Props = {
  api: SyncClient;
  /** Table of the nodes; "tables" when sharing whole tables (row ids = table ids). */
  tableId: string;
  rowIds: string[];
  /** What is being shared, in words ('"Plan"', '3 nodes'). */
  subject: string;
  onClose: () => void;
};

/** Levels the viewer may hand out: below admin for admins, everything for owners. */
const grantableLevels = (myLevel: NodeSharing['my_level'] | null): AccessLevel[] =>
  ACCESS_LEVELS.filter((level) => myLevel === null || myLevel === 'owner' || rankOf(level) < rankOf('admin'));

/** Touch screens: don't pop the keyboard up over the list before the user asks for it. */
const prefersTouch = (): boolean => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/** Opens the email app with a message (the user reviews and sends it there). */
const openEmail = (mailto: string) => { window.location.href = mailto; };

/** Puts the link on the clipboard and says so (or says it could not, with the link to copy by hand). */
async function copyLink(link: string) {
  try {
    await navigator.clipboard.writeText(link);
    toast.success('Link copied', { id: 'share-link-copied' });
  } catch (error) {
    logger.warn({ error: String(error) }, 'share: could not copy the link');
    toast.error(`Could not copy the link; copy it from here: ${link}`, { id: 'share-link-copied', duration: 15_000 });
  }
}

/**
 * Share one or several nodes (and everything under them): people by email at a level, and general access
 * for anyone with the link. Changes are queued like every other change, so sharing works offline; the list
 * shows them at once. On phones it is a bottom sheet.
 */
export default function ShareDialog({ api, tableId, rowIds, subject, onClose }: Props) {
  const single = rowIds.length === 1 ? rowIds[0] : null;
  const { sharing, loadError, applyLocally } = useNodeSharing(api, tableId, single);
  const online = useOnline();
  const [email, setEmail] = useState('');
  const [emailHint, setEmailHint] = useState(false);
  const [level, setLevel] = useState<AccessLevel>('edit');
  const { shareNotifyByEmail } = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const link = typeof window === 'undefined' ? '' : sharedLink(tableId, rowIds, window.location);
  /** Removing your own access takes a second tap (you may lose the node). */
  const [confirmingRemoval, setConfirmingRemoval] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const loading = Boolean(single) && !sharing && !loadError;
  const myLevel = sharing?.my_level ?? null;
  // Unknown (several nodes, or no copy offline): offer everything; the server refuses what is not allowed.
  const canManage = !loading && (myLevel === null || rankOf(myLevel) >= rankOf('admin'));
  const isMe = (grant: SharedGrant) => sharing?.me.includes(grant.principal) ?? false;

  /** Queue the grant for every node and show it at once. */
  const setGrant = (principal: string, nextLevel: AccessLevel | '') => {
    setConfirmingRemoval(null);
    for (const rowId of rowIds) {
      api.setNodeGrant(tableId, rowId, principal, nextLevel)
        .catch((error: unknown) => logger.error({ error: String(error), tableId, rowId, principal }, 'share: could not queue the change'));
    }
    applyLocally(principal, nextLevel);
  };

  const changeGrant = (grant: SharedGrant, nextLevel: AccessLevel | '') => {
    if (!nextLevel && isMe(grant) && confirmingRemoval !== grant.principal) {
      setConfirmingRemoval(grant.principal);
      return;
    }
    setGrant(grant.principal, nextLevel);
  };

  /** Shares with every address typed (several at once: comma, semicolon or space between them). */
  const addPeople = () => {
    const emails = emailsIn(email);
    const invalid = emails.filter((address) => !isEmail(address));
    if (emails.length === 0 || invalid.length > 0) {
      setEmailHint(true);
      return;
    }
    for (const address of emails) setGrant(emailPrincipal(address), level);
    setEmail('');
    setEmailHint(false);
    if (shareNotifyByEmail) openEmail(shareEmailLink(emails, subject, level, link));
  };

  if (typeof document === 'undefined') return null;
  const direct = sharing?.grants.filter((grant) => !grant.inherited) ?? [];
  const inherited = sharing?.grants.filter((grant) => grant.inherited) ?? [];
  const people = direct.filter((grant) => grant.principal !== PUBLIC_PRINCIPAL);
  const publicGrant = direct.find((grant) => grant.principal === PUBLIC_PRINCIPAL);
  const levels = grantableLevels(myLevel);

  return createPortal(
    <div className="dialog-backdrop share-backdrop" onMouseDown={onClose}>
      <div className="dialog share-dialog" role="dialog" aria-modal="true" aria-label={`Share ${subject}`} onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Share {subject}</h2>
        <p className="dialog-context">
          {tableId === TABLES_REGISTRY ? 'Everyone you add sees the whole table.' : 'Everyone you add also sees everything under it, including what is added later.'}
        </p>
        {!online && <p className="share-notice">Offline: changes are kept on this device and shared when you are back online.</p>}
        {online && loadError && <p className="share-notice">Who has access can’t be shown right now. You can still share; it is sent when the server answers.</p>}
        {sharing && !canManage && <p className="share-notice">You can see who has access; changing it needs “Can edit and share”.</p>}

        <form className="share-add" onSubmit={(e) => { e.preventDefault(); addPeople(); }}>
          <input
            type="text"
            inputMode="email"
            autoComplete="email"
            enterKeyHint="send"
            autoFocus={!prefersTouch()}
            placeholder="Add people by email (several: comma between)"
            value={email}
            disabled={!canManage}
            onChange={(e) => { setEmail(e.target.value); setEmailHint(false); }}
            aria-label="Emails of the people to share with"
            aria-invalid={emailHint}
            aria-describedby={emailHint ? 'share-email-hint' : undefined}
          />
          <LevelSelect value={level} levels={levels} disabled={!canManage} onChange={(next) => next && setLevel(next)} />
          <button type="submit" className="dialog-btn-primary" disabled={!canManage || !email.trim()}>Share</button>
          <label className="share-notify">
            <input type="checkbox" checked={shareNotifyByEmail} onChange={(e) => updateSetting('shareNotifyByEmail', e.target.checked)} />
            Email them the link (opens your email app)
          </label>
        </form>
        {emailHint && (
          <p id="share-email-hint" className="share-hint">
            {emailsIn(email).filter((address) => !isEmail(address)).join(', ') || 'That'} doesn’t look like an email address.
          </p>
        )}

        <div className="share-people" aria-busy={loading}>
          {loading && <p className="share-meta"><LoadingLabel label="Loading who has access…" /></p>}
          {people.length > 0 && (
            <ul className="share-list" aria-label="People with access">
              {people.map((grant) => (
                <li key={grant.principal} className="share-item">
                  <span className="share-who">
                    {principalLabel(grant.principal, grant.email)}
                    {isMe(grant) && <span className="share-meta"> (you)</span>}
                    {confirmingRemoval === grant.principal && (
                      <span className="share-hint"> Choose “Remove access” again to lose your access.</span>
                    )}
                  </span>
                  <LevelSelect
                    value={confirmingRemoval === grant.principal ? '' : grant.level}
                    levels={levels.includes(grant.level) ? levels : [...levels, grant.level]}
                    disabled={!canManage || (grant.level === 'owner' && myLevel !== 'owner')}
                    removable
                    onChange={(next) => changeGrant(grant, next)}
                  />
                  {grant.principal.startsWith('email:') && (
                    <button
                      type="button"
                      className="share-icon-btn"
                      title="Email them the link"
                      aria-label={`Email ${principalLabel(grant.principal)} the link`}
                      onClick={() => openEmail(shareEmailLink([principalLabel(grant.principal)], subject, grant.level, link))}
                    >✉</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="share-general">
          <span className="share-who">Anyone with the link, signed in or not</span>
          <LevelSelect
            value={publicGrant?.level ?? ''}
            levels={levels.filter((candidate) => candidate !== 'owner')}
            disabled={!canManage}
            removable
            noneLabel={loading ? '…' : 'No access'}
            onChange={(next) => setGrant(PUBLIC_PRINCIPAL, next)}
          />
          {publicGrant?.level === 'admin' && (
            <p className="share-hint share-general-warning">Anyone with the link can also change who has access.</p>
          )}
        </div>

        {inherited.length > 0 && (
          <details className="share-inherited">
            <summary>{inherited.length} more through {tableId === TABLES_REGISTRY ? 'a table above' : 'the nodes above or the table'}</summary>
            <ul className="share-list">
              {inherited.map((grant) => (
                <li key={`${grant.table_id}/${grant.row_id}/${grant.principal}`} className="share-item">
                  <span className="share-who">{principalLabel(grant.principal, grant.email)}{isMe(grant) && <span className="share-meta"> (you)</span>}</span>
                  <span className="share-meta">{ACCESS_LEVEL_LABELS[grant.level]} · via {viaLabel(tableId, grant)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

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

function LevelSelect({ value, levels, disabled, removable, noneLabel = 'Remove access', onChange }: {
  value: AccessLevel | '';
  levels: AccessLevel[];
  disabled?: boolean;
  removable?: boolean;
  noneLabel?: string;
  onChange: (level: AccessLevel | '') => void;
}) {
  return (
    <select className="share-level" value={value} disabled={disabled} aria-label="Access" onChange={(e) => onChange(e.target.value as AccessLevel | '')}>
      {removable && <option value="">{noneLabel}</option>}
      {levels.map((level) => <option key={level} value={level}>{ACCESS_LEVEL_LABELS[level]}</option>)}
    </select>
  );
}

/** Where an inherited grant comes from, as seen from the node being shared. */
function viaLabel(tableId: string, grant: SharedGrant): string {
  if (tableId === TABLES_REGISTRY) return 'a table above';
  return grant.table_id === TABLES_REGISTRY ? 'the table' : 'a node above';
}
