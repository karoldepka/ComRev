import { useEffect, useRef } from 'react';
import logger from '../utils/logger';

/**
 * While `hasUnsavedInput()` is true, closing or reloading the tab asks first (the browser's "Leave site?").
 * For text being typed that is not a change yet: committed changes are already safe on the device.
 * Checked when the user leaves, so it may read refs.
 */
export function useUnloadWarning(hasUnsavedInput: () => boolean): void {
  const checkRef = useRef(hasUnsavedInput);
  checkRef.current = hasUnsavedInput;

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!checkRef.current()) return;
      logger.info('leaving with unsaved input: asking the user first');
      event.preventDefault();
      // Older browsers show the dialog only when returnValue is set.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);
}
