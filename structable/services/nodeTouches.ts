/**
 * When a node was last touched: opened (zoomed into, its properties, shown in a slideshow, a cell of it being
 * edited) or edited. Its When Last Touched column, newest first, is the recently used. Edits stamp it on the server
 * too; an opening is sent from here, queued on the device first like every change, and is no edit (History leaves
 * it out). One touch of a node a minute from a tab at most: opening it again soon after changes nothing worth sending.
 */
import logger from '../utils/logger';
import { touchable, touchDue } from './lastTouched';
import { getSyncClient } from './syncClient';

/** When each node was last touched from this tab (ms), for TOUCH_INTERVAL_MS. */
const sentAt = new Map<string, number>();

/** Notes that the node was opened now (see the top of this file). */
export function touchNode(tableId: string, rowId: string): void {
  if (!touchable(tableId, rowId)) return;
  const now = Date.now();
  if (!touchDue(sentAt, rowId, now)) return;
  sentAt.set(rowId, now);
  const when = new Date(now).toISOString();
  getSyncClient()
    .then((client) => client.touchRow(tableId, rowId, when))
    .catch((error: unknown) => {
      sentAt.delete(rowId);
      logger.warn({ error: String(error), tableId, rowId }, 'touch: could not note that the node was opened');
    });
}
