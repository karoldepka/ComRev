'use client';

import { useSyncExternalStore } from 'react';
import { appClipboard$, type NodeClipboard } from '../services/appClipboard';

const subscribe = (onChange: () => void) => {
  const subscription = appClipboard$.subscribe(onChange);
  return () => subscription.unsubscribe();
};

/** The app clipboard (copied or cut nodes), re-rendering when it changes in any tab. */
export function useAppClipboard(): NodeClipboard | null {
  return useSyncExternalStore(subscribe, () => appClipboard$.value, () => null);
}
