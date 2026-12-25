/** 'silent': the browser is online, but the server is not heard. */
export type Connection = 'live' | 'silent' | 'offline';

/** Where the user's changes stand, as the sync status knows it. */
export type SyncFacts = {
  /** This build has a server at all. */
  hasServer: boolean;
  connection: Connection;
  isDownloading: boolean;
  /** How many changes are not on the server yet, and how many it refused. */
  pendingCount: number;
  refusedCount: number;
  /** How many of these this device could not store either: closing the tab would lose them. */
  onlyHereCount: number;
  /** Why this device can't store changes now, in plain words (null: it can). */
  storageFault: string | null;
};

/**
 * What the sync status shows: what matters most to someone who may close the tab comes first. 'local': this build has
 * no server, so nothing ever syncs. 'attention': a change was refused.
 */
export type SyncState = 'unstored' | 'synced' | 'uploading' | 'downloading' | 'offline' | 'local' | 'attention';

export function syncStateOf(facts: SyncFacts): SyncState {
  if (facts.onlyHereCount > 0) return 'unstored';
  if (!facts.hasServer) return 'local';
  if (facts.refusedCount > 0) return 'attention';
  if (facts.connection !== 'live') return 'offline';
  if (facts.pendingCount > 0) return 'uploading';
  if (facts.isDownloading) return 'downloading';
  return 'synced';
}

const APART: Record<Connection, string> = { live: 'Offline', offline: 'Offline', silent: 'Not connected' };

const changes = (count: number): string => `${count} change${count === 1 ? '' : 's'}`;

/** The status in a few words. */
export function syncLabel(facts: SyncFacts): string {
  const pending = facts.pendingCount;
  switch (syncStateOf(facts)) {
    case 'unstored':    return `${changes(facts.onlyHereCount)} only in this tab`;
    case 'local':       return pending > 0 ? `${changes(pending)} on this device only` : 'Offline copy · no server';
    case 'attention':   return `${changes(facts.refusedCount)} refused`;
    case 'offline':     return pending > 0 ? `${APART[facts.connection]} · ${changes(pending)} saved here` : APART[facts.connection];
    case 'uploading':   return `${changes(pending)} pending`;
    // What is on screen stays usable meanwhile (this device's copy), so not "Loading…".
    case 'downloading': return 'Updating…';
    case 'synced':      return 'All Changes Synced!';
  }
}

/** What the open panel says first: whether the user's changes are safe, and where they are. */
export function syncHeading(facts: SyncFacts): string {
  const pending = facts.pendingCount;
  switch (syncStateOf(facts)) {
    case 'unstored': {
      const [them, are] = facts.onlyHereCount === 1 ? ['It is', 'it is'] : ['They are', 'they are'];
      return `This device could not save ${changes(facts.onlyHereCount)}: ${facts.storageFault ?? "the browser's storage does not work"}. ${them} in this tab only, so keep it open until ${are} synced.`;
    }
    case 'offline':   return awayHeading(facts);
    case 'attention': return pending === 0 ? syncLabel(facts) : `${changes(pending)} not synced yet:`;
    case 'uploading': return `${changes(pending)} not synced yet:`;
    default:          return syncLabel(facts);
  }
}

function awayHeading({ connection, pendingCount, storageFault }: SyncFacts): string {
  const isSilent = connection === 'silent';
  const apart = isSilent ? "The server can't be reached, so changes made elsewhere may be missing here." : 'Offline.';
  const together = isSilent ? 'as soon as it answers' : "when you're back online";
  if (pendingCount > 0) return `${apart} ${changes(pendingCount)} saved on this device, not synced yet; they sync ${together}:`;
  return storageFault
    ? `${apart} This device can't save changes now (${storageFault}): those you make stay in this tab only, so keep it open until they sync.`
    : `${apart} Changes you make are saved on this device and sync ${together}.`;
}
