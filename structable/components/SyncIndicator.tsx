'use client';
import { Check, ChevronRight, CloudOff } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { BACKEND_OVERRIDE, HAS_BACKEND } from '../services/apiBase';
import { useOnline } from '../hooks/useOnline';
import { shownChangeText, type ChangeDetail, type ShownChange, type TextEdit } from '../services/pendingChanges';
import { changeBetween } from '../utils/textChange';
import DescribedChange from './DescribedChange';
import { Spinner } from './Spinner';
import type { ClassBadge } from './tree-table/classBadges';

/** A change the server refused, kept on this device: the user retries or discards it. */
type RefusedChange = ShownChange & { reason: string; deletedNode?: unknown };

/** How the nodes in the panel's changes are shown, and what following one does. */
type NodeLinks = { tableId: string; badgesFor: (classIds: string[]) => ClassBadge[]; onNavigate?: () => void };
const NodeLinksContext = createContext<NodeLinks>({ tableId: '', badgesFor: () => [] });

type Props = {
  isDownloading: boolean;
  /** The table on screen: where nodes of changes that name no table are. */
  tableId: string;
  /** Class icons of a node with these classes. */
  badgesFor: NodeLinks['badgesFor'];
  /** Everything not on the server yet: what the status counts is what the panel lists. */
  pendingChanges?: ShownChange[];
  /** Changes that reached the server lately, the latest first. */
  syncedChanges?: ShownChange[];
  refusedChanges?: RefusedChange[];
  onRetryRefused?: (id: string) => void;
  onDiscardRefused?: (id: string) => void;
  /** Brings back the deleted node a refused change is about, then sends the change (and the others about it) again. */
  onRestoreRefused?: (id: string) => void;
};

/** 'local': this build has no backend (see HAS_BACKEND), so nothing ever syncs. 'attention': a change was refused. */
type SyncState = 'synced' | 'uploading' | 'downloading' | 'offline' | 'local' | 'attention';

function deriveState(offline: boolean, uploads: boolean, downloading: boolean, refused: boolean): SyncState {
  if (!HAS_BACKEND) return 'local';
  if (refused)     return 'attention';
  if (offline)     return 'offline';
  if (uploads)     return 'uploading';
  if (downloading) return 'downloading';
  return 'synced';
}

const LABELS: Record<SyncState, string> = {
  synced:      'All Changes Synced!',
  uploading:   'Syncing…',
  // What is on screen stays usable meanwhile (this device's copy), so not "Loading…".
  downloading: 'Updating…',
  offline:     'Offline',
  local:       'Offline copy · no server',
  attention:   'Needs attention',
};

function stateLabel(state: SyncState, pendingUploads: number, refused: number): string {
  if (state === 'attention') return `${refused} change${refused !== 1 ? 's' : ''} refused`;
  const changes = `${pendingUploads} change${pendingUploads !== 1 ? 's' : ''}`;
  if (state === 'uploading') return `${changes} pending`;
  if (state === 'offline' && pendingUploads > 0) return `Offline · ${changes} saved here`;
  if (state === 'local' && pendingUploads > 0) return `${changes} on this device only`;
  return LABELS[state];
}

/** What the open panel says first: whether the user's changes are safe, and where they are. */
function panelHeading(state: SyncState, pendingUploads: number, label: string): string {
  const changes = `${pendingUploads} change${pendingUploads !== 1 ? 's' : ''}`;
  if (state === 'local') return label;
  if (state === 'attention') return pendingUploads === 0 ? label : `${changes} not synced yet:`;
  if (state === 'synced' || state === 'downloading') return label;
  if (state === 'offline') {
    return pendingUploads === 0
      ? "Offline. Changes you make are saved on this device and sync when you're back online."
      : `Offline. ${changes} saved on this device, not synced yet; they sync when you're back online:`;
  }
  return `${changes} not synced yet:`;
}

function formatAge(timestamp: number): string {
  const secs = Math.floor((Date.now() - timestamp) / 1000);
  if (secs < 5)  return 'just now';
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  return `${Math.floor(secs / 3600)}h ago`;
}

function canRetry(change: RefusedChange): boolean {
  return !change.reason.startsWith('not stored:');
}

function refusalReason(change: RefusedChange): string {
  if (change.reason.startsWith('not stored: __columns__:')) {
    return 'Columns setup is local-only and cannot be saved to the server.';
  }
  return change.reason;
}

/**
 * Room the top bars keep free on their right for the indicator (CSS var --sync-indicator-room), so it covers nothing:
 * its width, at least a syncing count's, so a quick save (synced → 1 pending → synced) moves nothing on screen.
 */
const MIN_ROOM_PX = 52;
function useReservedRoom(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = document.documentElement;
    const reserve = () => root.style.setProperty('--sync-indicator-room', `${Math.max(element.offsetWidth, MIN_ROOM_PX)}px`);
    reserve();
    const observer = new ResizeObserver(reserve);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--sync-indicator-room');
    };
  }, [ref]);
}

/** Passing states (sending, updating) come and go with every edit: a dot and a count or a spinner, the words in the tooltip. */
const isPassing = (state: SyncState): boolean => state === 'uploading' || state === 'downloading';

const neverChanges = () => () => {};
/** The tests' backend this device was pointed at (none on the server's render: the page hydrates as rendered). */
const useBackendOverride = () => useSyncExternalStore(neverChanges, () => BACKEND_OVERRIDE, () => null);

export default function SyncIndicator({
  isDownloading, tableId, badgesFor, pendingChanges = [], syncedChanges = [], refusedChanges = [], onRetryRefused, onDiscardRefused, onRestoreRefused,
}: Props) {
  const pendingUploads = pendingChanges.length;
  const isOffline = !useOnline();
  const [isOpen, setIsOpen] = useState(false);
  const nodeLinks: NodeLinks = { tableId, badgesFor, onNavigate: () => setIsOpen(false) };
  const [, forceRender] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useReservedRoom(buttonRef);

  // Refresh relative timestamps every 10s while panel is open
  useEffect(() => {
    if (!isOpen) return;
    const t = setInterval(() => forceRender((n) => n + 1), 10_000);
    return () => clearInterval(t);
  }, [isOpen]);

  // Close on outside click
  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setIsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen]);

  const state = deriveState(isOffline, pendingUploads > 0, isDownloading, refusedChanges.length > 0);
  const label = stateLabel(state, pendingUploads, refusedChanges.length);
  // No server is a permanent state, not news: a quiet icon, with the wording in the panel.
  const iconOnly = state === 'local' || state === 'synced';
  const className = [
    'sync-indicator',
    `sync-indicator--${state}`,
    iconOnly && 'sync-indicator--icon-only',
    iconOnly && pendingUploads > 0 && 'sync-indicator--has-pending',
  ].filter(Boolean).join(' ');

  const backendOverride = useBackendOverride();
  return (
    <div className="sync-indicator-wrapper" ref={wrapperRef}>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        title={isOpen ? undefined : label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-live="polite"
        onClick={() => setIsOpen((o) => !o)}
      >
        {state === 'synced' ? (
          <SyncedIcon />
        ) : iconOnly ? (
          <CloudOff size={14} aria-hidden />
        ) : (
          <>
            {state === 'downloading' ? <Spinner className="sync-spinner" /> : <span className="sync-dot" />}
            {!isPassing(state) && <span className="sync-label">{label}</span>}
          </>
        )}
        {state === 'uploading' && (
          <span className="sync-count">{pendingUploads}</span>
        )}
      </button>
      {backendOverride && (
        <span className="sync-test-backend" data-backend={backendOverride}>
          Tests’ backend
        </span>
      )}

      {isOpen && (
        <NodeLinksContext value={nodeLinks}>
        <div className="sync-panel" role="dialog" aria-label="Pending changes">
          {refusedChanges.length > 0 && (
            <RefusedList changes={refusedChanges} onRetry={onRetryRefused} onDiscard={onDiscardRefused} onRestore={onRestoreRefused} />
          )}
          <div className="sync-panel-header">
            <span>{panelHeading(state, pendingUploads, label)}</span>
            <button
              type="button"
              className="sync-panel-close"
              onClick={() => setIsOpen(false)}
              aria-label="Close"
            >
              ✕
            </button>
          </div>
          {pendingChanges.length > 0 && (
            <div className="sync-panel-list">
              {pendingChanges.map((change) => <ChangeLine key={change.id} change={change} mark={<span className="sync-panel-dot" />} />)}
            </div>
          )}
          {syncedChanges.length > 0 && (
            <section aria-label="Synced lately">
              <div className="sync-panel-header"><span>Already synced, the latest first:</span></div>
              <div className="sync-panel-list sync-panel-list--synced">
                {syncedChanges.map((change) => <ChangeLine key={change.id} change={change} mark={<Check size={12} className="sync-panel-check" aria-label="Synced" />} />)}
              </div>
            </section>
          )}
        </div>
        </NodeLinksContext>
      )}
    </div>
  );
}

/** Changes the server refused, with why, kept here until the user sends them again or lets them go. */
function RefusedList({ changes, onRetry, onDiscard, onRestore }: {
  changes: RefusedChange[];
  onRetry?: (id: string) => void;
  onDiscard?: (id: string) => void;
  onRestore?: (id: string) => void;
}) {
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
        {onDiscard && changes.length > 1 && (confirmingDiscardAll ? (
          <span className="sync-panel-refused-actions">
            <span>Discard all {changes.length}? They can&apos;t be brought back.</span>
            <button type="button" onClick={() => { setConfirmingDiscardAll(false); changes.forEach((change) => onDiscard(change.id)); }}>Discard all</button>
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
            <span className="sync-panel-age">{formatAge(change.timestamp)}</span>
            <button type="button" onClick={() => void copyChange(change)}>{copiedId === change.id ? 'Copied' : 'Copy'}</button>
            {change.deletedNode !== undefined && onRestore && (
              <button type="button" title="Bring the node back from the recycle bin, then apply this change" onClick={() => onRestore(change.id)}>
                Restore it and apply
              </button>
            )}
            {canRetry(change) && onRetry && change.deletedNode === undefined && <button type="button" onClick={() => onRetry(change.id)}>Retry</button>}
            {onDiscard && <button type="button" onClick={() => onDiscard(change.id)}>Discard</button>}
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
      {change.problem && <span className="sync-panel-reason">Not sent yet, trying again: {change.problem}</span>}
    </span>
  );
}

function ChangeLine({ change, mark }: { change: ShownChange; mark: ReactNode }) {
  return (
    <ExpandableChange details={change.details}>
      {mark}
      <ChangeText change={change} />
      <span className="sync-panel-age">{formatAge(change.timestamp)}</span>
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

/**
 * Synced: a cloud with a big check (3x lucide's CloudCheck), readable at a glance; a halo in the indicator's colour
 * keeps the check clear where it crosses the cloud's line.
 */
function SyncedIcon() {
  const check = 'M21 5 8.5 18.5 3 13';
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" strokeWidth={1.5} opacity={0.7} />
      <path d={check} strokeWidth={6} stroke="var(--surface-raised)" />
      <path d={check} strokeWidth={3} />
    </svg>
  );
}
