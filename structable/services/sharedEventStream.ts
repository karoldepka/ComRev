// One server event stream for all of this browser's tabs.
//
// Every tab used to hold its own gRPC Subscribe stream. Over plain HTTP/1.1 (the local backend) the browser allows
// only 6 connections per host, so a few open tabs used them all up and every other request waited forever.
// Now the tab holding a Web Lock keeps the one stream and relays its events to the other tabs on a
// BroadcastChannel. When that tab closes, the browser releases the lock and another tab takes over the stream.

import logger from '../utils/logger';

const STREAM_LOCK = 'structable-sync-stream';
const EVENTS_CHANNEL = 'structable-sync-events';

/** The parts of the WASM sync client this needs. */
type EventSource = {
  /** Opens the server stream; `onEvent` also gets this tab's own events. */
  subscribe(onEvent: (json: string) => void): () => void;
  /** Only this tab's own events (acks of its changes), no server stream. */
  listen(onEvent: (json: string) => void): void;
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
    source.subscribe(onEvent);
    return;
  }
  const channel = new BroadcastChannel(EVENTS_CHANNEL);
  let leading = false;

  // Until this tab holds the stream, server events come from the tab that does.
  source.listen(onEvent);
  channel.onmessage = (message: MessageEvent<string>) => {
    if (!leading) onEvent(message.data);
  };

  navigator.locks.request(STREAM_LOCK, () => {
    leading = true;
    logger.info('this tab now holds the server event stream for all tabs');
    source.subscribe((json) => {
      onEvent(json);
      if (!isOwnChangeEvent(json)) channel.postMessage(json);
    });
    // Never resolves: held until this tab closes, when the browser hands it to the next tab.
    return new Promise<void>(() => {});
  }).catch((error: unknown) => {
    logger.error({ error: String(error) }, 'could not take the shared server stream; this tab opens its own');
    if (!leading) {
      leading = true;
      source.subscribe(onEvent);
    }
  });
}
