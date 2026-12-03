'use client';
import { CloudOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HAS_BACKEND } from '../services/apiBase';
import { useOnline } from '../hooks/useOnline';

type PendingChange = { id: string; description: string; timestamp: number };
/** A change the server refused, kept on this device: the user retries or discards it. */
export type RefusedChange = { id: string; description: string; reason: string; timestamp: number };

type Props = {
  pendingUploads: number;
  isDownloading: boolean;
  pendingChanges?: PendingChange[];
  refusedChanges?: RefusedChange[];
  onRetryRefused?: (id: string) => void;
  onDiscardRefused?: (id: string) => void;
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
  synced:      'All changes synced',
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
  if (state === 'offline') {
    return pendingUploads === 0
      ? "Offline. Changes you make are saved on this device and sync when you're back online."
      : `Offline. ${changes} saved on this device, not synced yet; they sync when you're back online:`;
  }
  return pendingUploads === 0 ? 'All changes synced' : `${changes} not synced yet:`;
}

function formatAge(timestamp: number): string {
  const secs = Math.floor((Date.now() - timestamp) / 1000);
  if (secs < 5)  return 'just now';
  if (secs < 60) return `${secs}s ago`;
  return `${Math.floor(secs / 60)}m ago`;
}

export default function SyncIndicator({
  pendingUploads, isDownloading, pendingChanges = [], refusedChanges = [], onRetryRefused, onDiscardRefused,
}: Props) {
  const isOffline = !useOnline();
  const [isOpen, setIsOpen] = useState(false);
  const [, forceRender] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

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
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [isOpen]);

  const state = deriveState(isOffline, pendingUploads > 0, isDownloading, refusedChanges.length > 0);
  const label = stateLabel(state, pendingUploads, refusedChanges.length);
  // No server is a permanent state, not news: a quiet icon, with the wording in the panel.
  const iconOnly = state === 'local';
  const className = [
    'sync-indicator',
    `sync-indicator--${state}`,
    iconOnly && 'sync-indicator--icon-only',
    iconOnly && pendingUploads > 0 && 'sync-indicator--has-pending',
  ].filter(Boolean).join(' ');

  return (
    <div className="sync-indicator-wrapper" ref={wrapperRef}>
      <div
        className={className}
        title={isOpen ? undefined : label}
        aria-label={label}
        aria-live="polite"
        role="button"
        tabIndex={0}
        onClick={() => setIsOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setIsOpen((o) => !o); }}
      >
        {iconOnly ? (
          <CloudOff size={14} aria-hidden />
        ) : (
          <>
            <span className="sync-dot" />
            <span className="sync-label">{label}</span>
          </>
        )}
        {state === 'uploading' && (
          <span className="sync-count">{pendingUploads}</span>
        )}
      </div>

      {isOpen && (
        <div className="sync-panel" role="dialog" aria-label="Pending changes">
          {refusedChanges.length > 0 && (
            <RefusedList changes={refusedChanges} onRetry={onRetryRefused} onDiscard={onDiscardRefused} />
          )}
          <div className="sync-panel-header">
            <span>{panelHeading(state === 'attention' ? deriveState(isOffline, pendingUploads > 0, isDownloading, false) : state, pendingUploads, label)}</span>
            <button
              type="button"
              className="sync-panel-close"
              onClick={() => setIsOpen(false)}
              aria-label="Close"
            >
              ✕
            </button>
          </div>
          <div className="sync-panel-list">
            {pendingChanges.length === 0 ? (
              <div className="sync-panel-empty">Nothing to show</div>
            ) : (
              pendingChanges.map((c) => (
                <div key={c.id} className="sync-panel-item">
                  <span className="sync-panel-dot" />
                  <span className="sync-panel-desc">{c.description}</span>
                  <span className="sync-panel-age">{formatAge(c.timestamp)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Changes the server refused, with why, kept here until the user sends them again or lets them go. */
function RefusedList({ changes, onRetry, onDiscard }: {
  changes: RefusedChange[];
  onRetry?: (id: string) => void;
  onDiscard?: (id: string) => void;
}) {
  return (
    <div className="sync-panel-refused">
      <div className="sync-panel-header">
        <span>The server refused {changes.length === 1 ? 'this change' : `${changes.length} changes`}; kept on this device:</span>
      </div>
      {changes.map((change) => (
        <div key={change.id} className="sync-panel-refused-item">
          <div className="sync-panel-desc">{change.description}</div>
          <div className="sync-panel-reason">{change.reason}</div>
          <div className="sync-panel-refused-actions">
            <span className="sync-panel-age">{formatAge(change.timestamp)}</span>
            {onRetry && <button type="button" onClick={() => onRetry(change.id)}>Retry</button>}
            {onDiscard && <button type="button" onClick={() => onDiscard(change.id)}>Discard</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
