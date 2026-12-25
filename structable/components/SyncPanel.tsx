'use client';
import { Check, ChevronRight } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { shownChangeText, type ChangeDetail, type ShownChange, type TextEdit } from '../services/pendingChanges';
import { changeBetween } from '../utils/textChange';
import { timeAgo } from '../utils/timeAgo';
import DescribedChange from './DescribedChange';
import type { ClassBadge } from './tree-table/classBadges';

/** A change the server refused, kept on this device: the user retries or discards it. */
export type RefusedChange = ShownChange & { reason: string; deletedNode?: unknown };

/** The changes the panel lists. */
export type ListedChanges = {
  /** Those not on the server yet, or the first of them (they go out in this order). */
  pending: ShownChange[];
  /** Those that reached the server lately, the latest first. */
  synced: ShownChange[];
  refused: RefusedChange[];
};

/** What the user can do about a refused change (by its id). */
export type RefusalActions = {
  onRetryRefused: (id: string) => void;
  onDiscardRefused: (id: string) => void;
  /** Brings back the deleted node a refused change is about, then sends the change (and the others about it) again. */
  onRestoreRefused: (id: string) => void;
};

/** How the nodes in the panel's changes are shown, and what following one does. */
export type NodeLinks = {
  /** The table on screen: where nodes of changes that name no table are. */
  tableId: string;
  /** Class icons of a node with these classes. */
  badgesFor: (classIds: string[]) => ClassBadge[];
  onNavigate?: () => void;
};
const NodeLinksContext = createContext<NodeLinks>({ tableId: '', badgesFor: () => [] });

function canRetry(change: RefusedChange): boolean {
  return !change.reason.startsWith('not stored:');
}

function refusalReason(change: RefusedChange): string {
  if (change.reason.startsWith('not stored: __columns__:')) {
    return 'Columns setup is local-only and cannot be saved to the server.';
  }
  return change.reason;
}

const withoutLostConnection = (change: ShownChange): ShownChange =>
  (change.problem?.kind === 'connection' ? { ...change, problem: undefined } : change);

/** How often the ages ("5 min ago") are brought up to date. */
const AGES_REFRESH_MS = 10_000;

type Props = RefusalActions & Omit<NodeLinks, 'onNavigate'> & {
  /** What it says first: whether the user's changes are safe, and where they are. */
  heading: string;
  /** Whether the server is heard: when not, the heading says so, not each change again. */
  isConnected: boolean;
  changes: ListedChanges;
  /** All changes not on the server yet (the list may hold only the first of them). */
  pendingCount: number;
  onClose: () => void;
};

/** The sync status in full: the changes refused, waiting and sent lately, each in words. */
export default function SyncPanel({ heading, isConnected, changes, pendingCount, tableId, badgesFor, onClose, ...refusalActions }: Props) {
  const [, refreshAges] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => refreshAges((count) => count + 1), AGES_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const { synced, refused } = changes;
  const pending = isConnected ? changes.pending : changes.pending.map(withoutLostConnection);
  const more = pendingCount - pending.length;
  return (
    <NodeLinksContext value={{ tableId, badgesFor, onNavigate: onClose }}>
      <div className="sync-panel" role="dialog" aria-label="Pending changes">
        {refused.length > 0 && <RefusedList changes={refused} {...refusalActions} />}
        <div className="sync-panel-header">
          <span>{heading}</span>
          <button type="button" className="sync-panel-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {pending.length > 0 && (
          <div className="sync-panel-list">
            {pending.map((change) => <ChangeLine key={change.id} change={change} mark={<span className="sync-panel-dot" />} />)}
            {more > 0 && <div className="sync-panel-item">…and {more} more after these</div>}
          </div>
        )}
        {synced.length > 0 && (
          <section aria-label="Synced lately">
            <div className="sync-panel-header"><span>Already synced, the latest first:</span></div>
            <div className="sync-panel-list sync-panel-list--synced">
              {synced.map((change) => <ChangeLine key={change.id} change={change} mark={<Check size={12} className="sync-panel-check" aria-label="Synced" />} />)}
            </div>
          </section>
        )}
      </div>
    </NodeLinksContext>
  );
}

/** Changes the server refused, with why, kept here until the user sends them again or lets them go. */
function RefusedList({ changes, onRetryRefused, onDiscardRefused, onRestoreRefused }: RefusalActions & { changes: RefusedChange[] }) {
  // Discarding all asks once more first (it can't be undone); copying them before is offered by each one.
  const [confirmingDiscardAll, setConfirmingDiscardAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const copyChange = async (change: RefusedChange) => {
    const detailText = change.details?.map((detail) => `${detail.label}: ${detail.value}`).join('\n');
    const text = [
      shownChangeText(change),
      `Refused: ${refusalReason(change)}`,
      detailText,
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(change.id);
      setCopyError(null);
      window.setTimeout(() => setCopiedId((current) => current === change.id ? null : current), 1800);
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : 'The clipboard is unavailable');
    }
  };

  return (
    <div className="sync-panel-refused">
      <div className="sync-panel-header">
        <span>The server refused {changes.length === 1 ? 'this change' : `${changes.length} changes`}; kept on this device:</span>
        {changes.length > 1 && (confirmingDiscardAll ? (
          <span className="sync-panel-refused-actions">
            <span>Discard all {changes.length}? They can&apos;t be brought back.</span>
            <button type="button" onClick={() => { setConfirmingDiscardAll(false); changes.forEach((change) => onDiscardRefused(change.id)); }}>Discard all</button>
            <button type="button" onClick={() => setConfirmingDiscardAll(false)}>Keep</button>
          </span>
        ) : (
          <button type="button" className="sync-panel-discard-all" onClick={() => setConfirmingDiscardAll(true)}>Discard all…</button>
        ))}
      </div>
      {copyError && <div className="sync-panel-reason" role="alert">Could not copy: {copyError}</div>}
      {changes.map((change) => (
        <div key={change.id} className="sync-panel-refused-item">
          <ExpandableChange details={change.details}>
            <ChangeText change={change} />
          </ExpandableChange>
          <div className="sync-panel-reason">{refusalReason(change)}</div>
          {!canRetry(change) && <div className="sync-panel-reason">This change cannot be retried. Copy it before discarding.</div>}
          <div className="sync-panel-refused-actions">
            <span className="sync-panel-age">{timeAgo(change.timestamp)}</span>
            <button type="button" onClick={() => void copyChange(change)}>{copiedId === change.id ? 'Copied' : 'Copy'}</button>
            {change.deletedNode !== undefined && (
              <button type="button" title="Bring the node back from the recycle bin, then apply this change" onClick={() => onRestoreRefused(change.id)}>
                Restore it and apply
              </button>
            )}
            {canRetry(change) && change.deletedNode === undefined && <button type="button" onClick={() => onRetryRefused(change.id)}>Retry</button>}
            <button type="button" onClick={() => onDiscardRefused(change.id)}>Discard</button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The words of a text that an edit changed: as they were (struck through) and as they are now, one above the other. */
function EditedText({ edit }: { edit: TextEdit }) {
  const { lead, removed, added, trail } = changeBetween(edit.before, edit.after);
  return (
    <>
      <span className="sync-panel-edit">
        <span className="sync-panel-edit-label">Before</span>
        {edit.before ? <span>{lead}{removed && <del>{removed}</del>}{trail}</span> : <em>empty</em>}
      </span>
      <span className="sync-panel-edit sync-panel-edit--after">
        <span className="sync-panel-edit-label">After</span>
        {edit.after ? <span>{lead}{added && <ins>{added}</ins>}{trail}</span> : <em>empty</em>}
      </span>
    </>
  );
}

/** What a change did: in words, an edited text before and after, and why it could not be sent yet. */
function ChangeText({ change }: { change: ShownChange }) {
  const { tableId, badgesFor, onNavigate } = useContext(NodeLinksContext);
  return (
    <span className="sync-panel-desc">
      <DescribedChange
        className="sync-panel-what"
        description={change.description}
        findNode={(id) => change.nodes[id]}
        tableId={change.tableId ?? tableId}
        badgesFor={badgesFor}
        onNavigate={onNavigate}
      />
      {change.edit && <EditedText edit={change.edit} />}
      {change.problem && <span className="sync-panel-reason">Not sent yet, trying again: {change.problem.reason}</span>}
    </span>
  );
}

function ChangeLine({ change, mark }: { change: ShownChange; mark: ReactNode }) {
  return (
    <ExpandableChange details={change.details}>
      {mark}
      <ChangeText change={change} />
      <span className="sync-panel-age">{timeAgo(change.timestamp)}</span>
    </ExpandableChange>
  );
}

/** A click on a link in the line follows it only. */
const isOnLink = (event: ReactMouseEvent) => event.target instanceof Element && event.target.closest('a') !== null;

/** A change's line; clicking it (when there are details) shows or hides everything about the change. */
function ExpandableChange({ details, children }: { details?: ChangeDetail[]; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  if (!details?.length) return <div className="sync-panel-item">{children}</div>;
  return (
    <div className="sync-panel-change">
      <div
        className="sync-panel-item sync-panel-item--expandable"
        onClick={(event) => { if (!isOnLink(event)) setExpanded((open) => !open); }}
      >
        {children}
        {/* For the keyboard; its click reaches the line. */}
        <button type="button" className="sync-panel-expand" aria-expanded={expanded} aria-label="Everything about this change">
          <ChevronRight size={12} className="sync-panel-chevron" aria-hidden />
        </button>
      </div>
      {expanded && (
        <dl className="sync-panel-details">
          {details.map((detail) => (
            <div key={detail.label} className="sync-panel-detail">
              <dt>{detail.label}</dt>
              <dd>{detail.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
