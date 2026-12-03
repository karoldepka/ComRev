'use client';

import { useCallback, useSyncExternalStore } from 'react';
import type { BehaviorSubject } from 'rxjs';

/** The current value of an rxjs BehaviorSubject, re-rendering when it changes; `serverValue` while rendering on the server. */
export function useBehaviorSubject<T>(subject: BehaviorSubject<T>, serverValue: T): T {
  const subscribe = useCallback((onChange: () => void) => {
    const subscription = subject.subscribe(onChange);
    return () => subscription.unsubscribe();
  }, [subject]);
  return useSyncExternalStore(subscribe, () => subject.value, () => serverValue);
}
