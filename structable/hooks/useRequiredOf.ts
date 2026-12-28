import { useCallback, useEffect, useState } from 'react';
import logger from '../utils/logger';

/** What a new item of a class must have besides its name, by name. */
export type RequiredOf = (classId: string) => Promise<string[]>;

/** Without an answer by then (offline, never seen on this device) the item is made; what it lacks is marked. */
const LONGEST_WAIT_MS = 3000;

const nothingAfter = (ms: number) => new Promise<string[]>((resolve) => { setTimeout(() => resolve([]), ms); });

/** What new items of these classes must have: `known` once looked up (at once on showing a class), `lookUp` waits for it. */
export function useRequiredOfAll(requiredOf: RequiredOf | undefined, classIds: readonly string[]) {
  const [known, setKnown] = useState<Readonly<Record<string, string[]>>>({});
  const lookUp = useCallback(async (classId: string): Promise<string[]> => {
    if (known[classId] || !requiredOf) return known[classId] ?? [];
    const names = await Promise.race([requiredOf(classId), nothingAfter(LONGEST_WAIT_MS)]).catch((error: unknown) => {
      logger.warn({ error: String(error), classId }, 'new item: could not look up what its class requires');
      return [];
    });
    setKnown((before) => ({ ...before, [classId]: names }));
    return names;
  }, [known, requiredOf]);
  const key = classIds.join('|');
  useEffect(() => { if (key) key.split('|').forEach((classId) => void lookUp(classId)); }, [key, lookUp]);
  return { known, lookUp };
}

/** The same for one class (none yet: undefined). */
export function useRequiredOf(requiredOf: RequiredOf | undefined, classId: string | undefined) {
  const { known, lookUp } = useRequiredOfAll(requiredOf, classId === undefined ? [] : [classId]);
  return {
    known: classId === undefined ? undefined : known[classId],
    lookUp: useCallback(() => (classId === undefined ? Promise.resolve([]) : lookUp(classId)), [classId, lookUp]),
  };
}
