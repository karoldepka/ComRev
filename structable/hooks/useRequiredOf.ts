import { useCallback, useEffect, useState } from 'react';
import logger from '../utils/logger';

/** What a new item of a class must have besides its name, by name. */
export type RequiredOf = (classId: string) => Promise<string[]>;

/** Without an answer by then (offline, never seen on this device) the item is made; what it lacks is marked. */
const LONGEST_WAIT_MS = 3000;

const nothingAfter = (ms: number) => new Promise<string[]>((resolve) => { setTimeout(() => resolve([]), ms); });

/** What a new item of the class must have: `known` once looked up (at once on showing the class), `lookUp` waits for it. */
export function useRequiredOf(requiredOf: RequiredOf | undefined, classId: string | undefined) {
  const [byClass, setByClass] = useState<Readonly<Record<string, string[]>>>({});
  const known = classId === undefined ? undefined : byClass[classId];
  const lookUp = useCallback(async (): Promise<string[]> => {
    if (known || !requiredOf || classId === undefined) return known ?? [];
    const names = await Promise.race([requiredOf(classId), nothingAfter(LONGEST_WAIT_MS)]).catch((error: unknown) => {
      logger.warn({ error: String(error), classId }, 'new item: could not look up what its class requires');
      return [];
    });
    setByClass((before) => ({ ...before, [classId]: names }));
    return names;
  }, [known, requiredOf, classId]);
  useEffect(() => { void lookUp(); }, [lookUp]);
  return { known, lookUp };
}
