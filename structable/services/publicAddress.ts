import { problemOf } from '../utils/problems';
import { OPEN_LISTS } from './knownAccess';
import { nodeOfAddress } from './nodeAddress';
import { readThrough } from './offlineReads';
import { fetchLiveTable, openedTablePath } from './openedTable';
import { fetchLiveNodeSharing, sharingPath, type NodeSharing } from './sharing';

/** What an address shows that may be open to anyone with the link: a table, or one node (a board too). */
export type LinkedThing = { tableId: string; rowId: string | null };

const BOARDS_TABLE_ID = 'board';

/** What the page at `path` shows; null: nothing that is opened by a link (e.g. one's own list of tables). */
export function linkedThingAt(path: string, search: string): LinkedThing | null {
  const [page, id] = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (!id) return null;
  if (page === 'b') return { tableId: BOARDS_TABLE_ID, rowId: id };
  if (page !== 't') return null;
  // Everyone may open the lists of boards and classes (they show what is theirs): only a node in them is a link's.
  if (!OPEN_LISTS.has(id)) return { tableId: id, rowId: null };
  const rowId = nodeOfAddress(path, search);
  return rowId ? { tableId: id, rowId } : null;
}

const CLOSED: NodeSharing = { my_level: 'none', me: [], grants: [] };

/** Who has access to a node, for whoever asks; what is closed to them is an answer too, not a failure. */
const sharingOrClosed = (tableId: string, rowId: string): Promise<NodeSharing> => fetchLiveNodeSharing(tableId, rowId)
  .catch((error: unknown) => {
    if (problemOf(error).kind === 'refused') return CLOSED;
    throw error;
  });

/** Whether whoever uses the app may open it. Offline: as this device last heard. */
export async function mayOpen({ tableId, rowId }: LinkedThing): Promise<boolean> {
  if (rowId === null) return (await readThrough(openedTablePath(tableId), () => fetchLiveTable(tableId))).value !== null;
  return (await readThrough(sharingPath(tableId, rowId), () => sharingOrClosed(tableId, rowId))).value.my_level !== 'none';
}
