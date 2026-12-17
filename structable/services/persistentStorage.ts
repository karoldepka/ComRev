// Asks the browser not to clear this site's storage on its own: waiting changes and the kept history live there.
// Without that a browser short of space may empty it at any time (Safari: after 7 days without a visit).

import logger from '../utils/logger';
import { localStore } from './localStore';

/** Some browsers ask the user, others decide from how much the site is used: worth asking again, but not often. */
const ASK_AGAIN_MS = 30 * 24 * 60 * 60 * 1000;

/** Call when there is something to keep (the first change made here), not on opening the page. */
export async function askForPersistentStorage(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return;
  try {
    if (await navigator.storage.persisted()) return;
    if (Date.now() - localStore.getAskedToPersist() < ASK_AGAIN_MS) return;
    localStore.setAskedToPersist(Date.now());
    const granted = await navigator.storage.persist();
    logger.info({ granted }, 'asked the browser to keep this site\'s storage');
  } catch (error) {
    logger.warn({ error: String(error) }, 'could not ask the browser to keep this site\'s storage');
  }
}
