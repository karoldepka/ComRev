import { BehaviorSubject } from 'rxjs';
import logger from '../utils/logger';

/** This page's build (see next.config.mjs). */
const OWN_BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID ?? '';
/** How often an open page asks whether a newer build runs (also each time it comes into view). */
const CHECK_EVERY_MS = 5 * 60_000;

/** Whether a newer build of the app is out than the one this page runs. */
export const newerVersion$ = new BehaviorSubject<boolean>(false);

/** Asks the server which build it runs; true when it is not this page's. */
async function checkVersion(): Promise<void> {
  if (!OWN_BUILD_ID || newerVersion$.value) return;
  const started = performance.now();
  try {
    const response = await fetch('/api/version', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { buildId } = await response.json() as { buildId?: string };
    if (buildId && buildId !== OWN_BUILD_ID) {
      logger.info({ own: OWN_BUILD_ID, running: buildId, ms: Math.round(performance.now() - started) }, 'app version: a newer one is out');
      newerVersion$.next(true);
    }
  } catch (error) {
    // Offline or a server fault: asked again later; this page keeps working as it is.
    logger.debug({ error: String(error) }, 'app version: could not ask which one runs');
  }
}

let watching = false;

/** Starts asking (once per page): now, every few minutes, and whenever the page comes back into view. */
export function watchForNewVersion(): void {
  if (watching || typeof window === 'undefined' || process.env.NODE_ENV === 'development') return;
  watching = true;
  void checkVersion();
  window.setInterval(() => void checkVersion(), CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkVersion();
  });
}
