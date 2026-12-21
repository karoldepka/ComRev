'use client';

import { useSyncExternalStore } from 'react';

/** Phones and tablets: a touch screen or a narrow window (the outliner toolbar and the bigger + button show then too). */
export const TOUCH_LAYOUT_QUERY = '(pointer: coarse), (max-width: 767px)';

function subscribe(listener: () => void): () => void {
  const query = window.matchMedia(TOUCH_LAYOUT_QUERY);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

/** Whether the page is laid out for touch (see TOUCH_LAYOUT_QUERY), re-rendering when that changes. */
export function useTouchLayout(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(TOUCH_LAYOUT_QUERY).matches, () => false);
}
