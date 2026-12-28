'use client';

import { useEffect, useState } from 'react';

/** Whether something has been so for `afterMs` without a break: for signs of what passes by, that a short while of it is not worth. */
export function useLasts(isSo: boolean, afterMs: number): boolean {
  const [hasLasted, setHasLasted] = useState(false);
  useEffect(() => {
    if (!isSo) return;
    const timer = window.setTimeout(() => setHasLasted(true), afterMs);
    return () => {
      window.clearTimeout(timer);
      setHasLasted(false);
    };
  }, [isSo, afterMs]);
  return isSo && hasLasted;
}
