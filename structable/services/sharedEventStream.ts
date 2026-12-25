// One server event stream for all of this browser's tabs.
//
// Every tab used to hold its own gRPC Subscribe stream. Over plain HTTP/1.1 (the local backend) the browser allows
// only 6 connections per host, so a few open tabs used them all up and every other request waited forever.
// Now the leading tab (tabLeader.ts) keeps the one stream and relays its events to the other tabs on a
// BroadcastChannel. When that tab closes, or no longer answers, another one takes over the stream.

import logger from '../utils/logger';
import { TabLeader } from './tabLeader';

const STREAM_LOCK = 'structable-sync-stream';
const EVENTS_CHANNEL = 'structable-sync-events';
const LEADER_CHANNEL = 'structable-sync-leader';

/** The leading tab passes on the server's heartbeat, every 20 s: silent for so long, it may be frozen. */
const SILENCE_MS = 50_000;
const CHECK_EVERY_MS = 10_000;

/** The parts of the WASM sync client this needs. */
type EventSource = {
  /** Who gets this tab's own events (acks of its changes) and, while the stream is held here, the server's. */
  set_on_event(onEvent: (json: string) => void): void;
  /** Holds the server stream here (as whoever is signed in) until closed. `missed`: another tab held it until now. */
  open_event_stream(missed: boolean): void;
  close_event_stream(): void;
};

/** Events about this tab's own changes (acks, refusals): never relayed to other tabs. */
function isOwnChangeEvent(json: string): boolean {
  return json.startsWith('{"ack"') || json.startsWith('{"error"');
}

/**
 * Calls `onEvent` with every server event (and this tab's own events) for the rest of this tab's life, sharing one
 * server stream between all tabs. Call once per tab: a started stream runs until the tab closes.
 */
export function startSharedServerEvents(source: EventSource, onEvent: (json: string) => void): void {
  if (typeof navigator === 'undefined' || !navigator.locks || typeof BroadcastChannel === 'undefined') {
    logger.info('no Web Locks or BroadcastChannel: this tab keeps its own server stream');
    source.set_on_event(onEvent);
    source.open_event_stream(false);
    return;
  }
  const events = new BroadcastChannel(EVENTS_CHANNEL);
  const leader = new TabLeader(STREAM_LOCK, {
    begin: (isSuccessor) => {
      logger.info({ isSuccessor }, 'this tab now holds the server event stream for all tabs');
      source.open_event_stream(isSuccessor);
    },
    end: () => source.close_event_stream(),
  }, { locks: navigator.locks, channel: new BroadcastChannel(LEADER_CHANNEL) });

  // Until this tab holds the stream, server events come from the tab that does.
  let heardAt = Date.now();
  source.set_on_event((json) => {
    onEvent(json);
    if (leader.isLeading && !isOwnChangeEvent(json)) events.postMessage(json);
  });
  events.onmessage = (message: MessageEvent<string>) => {
    heardAt = Date.now();
    if (!leader.isLeading) onEvent(message.data);
  };

  const missLeader = () => {
    if (document.visibilityState !== 'visible' || Date.now() - heardAt < SILENCE_MS) return;
    // Also when it answers (the server is what is silent): asked again after another while.
    heardAt = Date.now();
    void leader.check();
  };
  setInterval(missLeader, CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', missLeader);
}

/**
 * A tab that asked for the stream more than once has leaked sync clients (each one keeps a connection that can't be
 * closed; before one client per tab was kept across development hot reloads, every reload added one). Enough of
 * them use up the browser's connections to the backend, and no tab can send changes. Such a tab reloads itself:
 * its queued changes are on the device, and the browser asks first if anything typed is unsaved.
 */
export async function reloadIfStreamLeaked(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.locks || typeof crypto === 'undefined') return;
  // This tab's lock client id: the holder of a lock only it asks for.
  const probe = `structable-probe-${crypto.randomUUID()}`;
  await navigator.locks.request(probe, async () => {
    const { held = [], pending = [] } = await navigator.locks.query();
    const thisTab = held.find((lock) => lock.name === probe)?.clientId;
    const requests = [...held, ...pending].filter((lock) => lock.name === STREAM_LOCK && lock.clientId === thisTab).length;
    if (requests <= 1) return;
    logger.warn({ requests }, 'this tab asked for the server stream more than once (leaked sync clients); reloading');
    window.location.reload();
  });
}
