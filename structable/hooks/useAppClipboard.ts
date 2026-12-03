'use client';

import { appClipboard$, type NodeClipboard } from '../services/appClipboard';
import { useBehaviorSubject } from './useBehaviorSubject';

/** The app clipboard (copied or cut nodes), re-rendering when it changes in any tab. */
export function useAppClipboard(): NodeClipboard | null {
  return useBehaviorSubject(appClipboard$, null);
}
