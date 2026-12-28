'use client';
import { CloudOff } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { useLasts } from '../hooks/useLasts';
import { BACKEND_OVERRIDE, HAS_BACKEND } from '../services/apiBase';
import { syncHeading, syncLabel, syncStateOf, type SyncFacts, type SyncState } from '../services/syncState';
import { Spinner } from './Spinner';
import SyncPanel, { type ListedChanges, type NodeLinks, type RefusalActions } from './SyncPanel';

type Props = RefusalActions & Omit<NodeLinks, 'onNavigate'> & Omit<SyncFacts, 'hasServer'> & {
  /** The changes in words: asked for only while the panel is open (there can be thousands). */
  listChanges: () => ListedChanges;
};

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

/** One shorter than this (a quick save) only has the check fade for a moment: never "synced" while anything waits, and calm. */
const PASSING_SHOWN_AFTER_MS = 1_000;

const neverChanges = () => () => {};
/** The tests' backend this device was pointed at (none on the server's render: the page hydrates as rendered). */
const useBackendOverride = () => useSyncExternalStore(neverChanges, () => BACKEND_OVERRIDE, () => null);

export default function SyncIndicator({
  connection, isDownloading, pendingCount, refusedCount, onlyHereCount, storageFault, tableId, badgesFor, listChanges, ...refusalActions
}: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useReservedRoom(buttonRef);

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

  const facts: SyncFacts = { hasServer: HAS_BACKEND, connection, isDownloading, pendingCount, refusedCount, onlyHereCount, storageFault };
  const state = syncStateOf(facts);
  const label = syncLabel(facts);
  const isLasting = useLasts(isPassing(state), PASSING_SHOWN_AFTER_MS);
  const isCloud = state === 'synced' || (isPassing(state) && !isLasting);
  // No server is a permanent state, not news: a quiet icon, with the wording in the panel.
  const iconOnly = state === 'local' || isCloud;
  const className = [
    'sync-indicator',
    `sync-indicator--${state}`,
    iconOnly && 'sync-indicator--icon-only',
    state === 'local' && pendingCount > 0 && 'sync-indicator--has-pending',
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
        {isCloud ? (
          <CloudIcon isSynced={state === 'synced'} />
        ) : iconOnly ? (
          <CloudOff size={14} aria-hidden />
        ) : (
          <>
            {state === 'downloading' ? <Spinner className="sync-spinner" /> : <span className="sync-dot" />}
            {!isPassing(state) && <span className="sync-label">{label}</span>}
          </>
        )}
        {state === 'uploading' && !isCloud && (
          <span className="sync-count">{pendingCount}</span>
        )}
      </button>
      {backendOverride && (
        <span className="sync-test-backend" data-backend={backendOverride}>
          Tests’ backend
        </span>
      )}

      {isOpen && (
        <SyncPanel
          heading={syncHeading(facts)}
          isConnected={connection === 'live'}
          changes={listChanges()}
          pendingCount={pendingCount}
          tableId={tableId}
          badgesFor={badgesFor}
          onClose={() => setIsOpen(false)}
          {...refusalActions}
        />
      )}
    </div>
  );
}

/**
 * A cloud, synced: with a big check (3x lucide's CloudCheck), readable at a glance; a halo in the indicator's colour
 * keeps the check clear where it crosses the cloud's line.
 */
function CloudIcon({ isSynced }: { isSynced: boolean }) {
  const check = 'M21 5 8.5 18.5 3 13';
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" strokeWidth={1.5} opacity={0.7} />
      <g className="sync-check" opacity={isSynced ? 1 : 0}>
        <path d={check} strokeWidth={6} stroke="var(--surface-raised)" />
        <path d={check} strokeWidth={3} />
      </g>
    </svg>
  );
}
