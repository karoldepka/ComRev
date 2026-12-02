'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ACCESS_LEVEL_LABELS,
  ACCESS_LEVELS,
  emailPrincipal,
  fetchNodeSharing,
  isEmail,
  PUBLIC_PRINCIPAL,
  principalLabel,
  rankOf,
  TABLES_REGISTRY,
  type AccessLevel,
  type NodeSharing,
  type SharedGrant,
} from '../services/sharing';
import type { SyncClient } from '../services/syncClient';
import logger from '../utils/logger';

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

/**
 * Share one or several nodes (and everything under them): people by email at a level, and general access
 * for anyone with the link. Changes are queued like every other change (they work offline).
 */
export default function ShareDialog({ api, tableId, rowIds, subject, onClose }: Props) {
  const single = rowIds.length === 1 ? rowIds[0] : null;
  const [sharing, setSharing] = useState<NodeSharing | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<AccessLevel>('edit');

  useEffect(() => {
    if (!single) return;
    let active = true;
    fetchNodeSharing(tableId, single)
      .then((next) => { if (active) setSharing(next); })
      .catch((error: unknown) => {
        logger.warn({ error: String(error), tableId, rowId: single }, 'share: could not read who has access');
        if (active) setLoadError(String(error instanceof Error ? error.message : error));
      });
    return () => { active = false; };
  }, [tableId, single]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const myLevel = sharing?.my_level ?? null;
  // Unknown (several nodes, or offline): offer everything; the server refuses what is not allowed.
  const canManage = myLevel === null || rankOf(myLevel) >= rankOf('admin');

  /** Queue the grant for every node and show it at once. */
  const setGrant = (principal: string, nextLevel: AccessLevel | '') => {
    for (const rowId of rowIds) {
      api.setNodeGrant(tableId, rowId, principal, nextLevel)
        .catch((error: unknown) => logger.error({ error: String(error), tableId, rowId, principal }, 'share: could not queue the change'));
    }
    if (!single) return;
    setSharing((prev) => prev && { ...prev, grants: withDirectGrant(prev.grants, tableId, single, principal, nextLevel) });
  };

  const addPerson = () => {
    if (!isEmail(email)) return;
    setGrant(emailPrincipal(email), level);
    setEmail('');
  };

  if (typeof document === 'undefined') return null;
  const direct = sharing?.grants.filter((grant) => !grant.inherited) ?? [];
  const inherited = sharing?.grants.filter((grant) => grant.inherited) ?? [];
  const people = direct.filter((grant) => grant.principal !== PUBLIC_PRINCIPAL);
  const publicGrant = direct.find((grant) => grant.principal === PUBLIC_PRINCIPAL);
  const isMe = (grant: SharedGrant) => sharing?.me.includes(grant.principal) ?? false;
  const levels = grantableLevels(myLevel);

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog share-dialog" role="dialog" aria-modal="true" aria-label={`Share ${subject}`} onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="dialog-title">Share {subject}</h2>
        <p className="dialog-context">
          {tableId === TABLES_REGISTRY ? 'Everyone you add sees the whole table.' : 'Everyone you add also sees everything under it, including what is added later.'}
        </p>
        {!canManage && <p className="dialog-context">You can see who has access; changing it needs “Can edit and share”.</p>}
        {loadError && <p className="dialog-error">Who has access can’t be shown right now ({loadError}). You can still share; it is sent when the server is reachable.</p>}

        <form className="share-add" onSubmit={(e) => { e.preventDefault(); addPerson(); }}>
          <input
            type="email"
            autoFocus
            placeholder="Add people by email"
            value={email}
            disabled={!canManage}
            onChange={(e) => setEmail(e.target.value)}
            aria-label="Email of the person to share with"
          />
          <LevelSelect value={level} levels={levels} disabled={!canManage} onChange={(next) => next && setLevel(next)} />
          <button type="submit" className="dialog-btn-primary" disabled={!canManage || !isEmail(email)}>Share</button>
        </form>

        {single && !sharing && !loadError && <p className="dialog-context">Loading who has access…</p>}
        {people.length > 0 && (
          <ul className="share-list" aria-label="People with access">
            {people.map((grant) => (
              <li key={grant.principal} className="share-item">
                <span className="share-who">{principalLabel(grant.principal, grant.email)}{isMe(grant) && <span className="share-meta"> (you)</span>}</span>
                <LevelSelect
                  value={grant.level}
                  levels={levels.includes(grant.level) ? levels : [...levels, grant.level]}
                  disabled={!canManage || (grant.level === 'owner' && myLevel !== 'owner')}
                  removable
                  onChange={(next) => setGrant(grant.principal, next)}
                />
              </li>
            ))}
          </ul>
        )}

        <div className="share-general">
          <span className="share-who">Anyone with the link, signed in or not</span>
          <LevelSelect
            value={publicGrant?.level ?? ''}
            levels={levels.filter((candidate) => rankOf(candidate) <= rankOf('edit'))}
            disabled={!canManage}
            removable
            noneLabel="No access"
            onChange={(next) => setGrant(PUBLIC_PRINCIPAL, next)}
          />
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
    <select className="share-level" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as AccessLevel | '')}>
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

/** `grants` with this node's grant for `principal` set to `level` ('' removes it). */
function withDirectGrant(grants: SharedGrant[], tableId: string, rowId: string, principal: string, level: AccessLevel | ''): SharedGrant[] {
  const others = grants.filter((grant) => grant.inherited || grant.principal !== principal);
  if (!level) return others;
  const previous = grants.find((grant) => !grant.inherited && grant.principal === principal);
  return [...others, {
    table_id: tableId,
    row_id: rowId,
    principal,
    level,
    inherited: false,
    email: previous?.email ?? null,
    when_created: previous?.when_created ?? new Date().toISOString(),
  }];
}
