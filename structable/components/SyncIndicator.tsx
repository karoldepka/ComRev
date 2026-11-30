'use client';
import { CloudOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HAS_BACKEND } from '../services/apiBase';

type PendingChange = { id: string; description: string; timestamp: number };

type Props = {
  pendingUploads: number;
  isDownloading: boolean;
  pendingChanges?: PendingChange[];
};

/** 'local': this build has no backend (see HAS_BACKEND), so nothing ever syncs. */
type SyncState = 'synced' | 'uploading' | 'downloading' | 'offline' | 'local';

function deriveState(offline: boolean, uploads: boolean, downloading: boolean): SyncState {
  if (!HAS_BACKEND) return 'local';
  if (offline)     return 'offline';
  if (uploads)     return 'uploading';
  if (downloading) return 'downloading';
  return 'synced';
}

const LABELS: Record<SyncState, string> = {
  synced:      'All changes synced',
  uploading:   'Syncing…',
  downloading: 'Loading…',
  offline:     'Offline',
  local:       'Offline copy · no server',
};

function stateLabel(state: SyncState, pendingUploads: number): string {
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

export default function SyncIndicator({ pendingUploads, isDownloading, pendingChanges = [] }: Props) {
  const [isOffline, setIsOffline] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [, forceRender] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setIsOffline(!navigator.onLine);
    const goOnline  = () => setIsOffline(false);
    const goOffline = () => setIsOffline(true);
    window.addEventListener('online',  goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online',  goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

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

  const state = deriveState(isOffline, pendingUploads > 0, isDownloading);
  const label = stateLabel(state, pendingUploads);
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
