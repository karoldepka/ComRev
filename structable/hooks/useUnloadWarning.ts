import { useEffect } from 'react';
import logger from '../utils/logger';

/**
 * While `hasUnsaved` is true, closing or reloading the tab asks first (the browser's "Leave site?").
 * The listener exists only meanwhile: added when something becomes unsaved, removed as soon as it is saved
 * (a permanent beforeunload listener costs the page the back/forward cache in some browsers).
 */
export function useUnloadWarning(hasUnsaved: boolean): void {
  useEffect(() => {
    if (!hasUnsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      logger.info('leaving with unsaved work: asking the user first');
      event.preventDefault();
      // Older browsers show the dialog only when returnValue is set.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsaved]);
}
