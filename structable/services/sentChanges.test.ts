import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recentSent, SENT_MEMORY_MS, SentChanges } from './sentChanges';
import type { QueuedChange, SentChange } from './syncClient';

const edit = (id: string, column: string): QueuedChange =>
  ({ id, target: `patch_cell:t:r:${column}`, description: '', enqueued_at: 0, kind: 'patch_cell', data: {} });
const sent = (id: string, column: string, sentAt: number): SentChange => ({ change: edit(id, column), sentAt });
const ids = (entries: SentChange[]) => entries.map((entry) => entry.change.id);

describe('recentSent', () => {
  it('keeps of each cell only the last edit, where it was sent', () => {
    const entries = [sent('first', 'notes', 1), sent('other cell', 'done', 2), sent('second', 'notes', 3)];
    expect(ids(recentSent(entries, 10, 100))).toEqual(['other cell', 'second']);
  });

  it('keeps the newest ones, and forgets those sent long ago', () => {
    const entries = [sent('a', 'a', 1), sent('b', 'b', 2), sent('c', 'c', 3)];
    expect(ids(recentSent(entries, 10, 2))).toEqual(['b', 'c']);
    expect(ids(recentSent(entries, SENT_MEMORY_MS + 2, 100))).toEqual(['c']);
  });
});

describe('SentChanges', () => {
  const START = 1_000_000;
  let stored: SentChange[];
  let writes: number;
  const storage = { read: () => stored, write: (entries: SentChange[]) => { stored = entries; writes += 1; } };
  beforeEach(() => { vi.useFakeTimers({ now: START }); stored = []; writes = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it('knows what was sent since a copy was read, and the latest first for the sync panel', () => {
    const changes = new SentChanges(storage);
    changes.add(edit('before', 'a'), START - 10);
    changes.add(edit('first', 'b'), START);
    changes.add(edit('later', 'a'), START + 10);
    expect(changes.since(START).map((change) => change.id)).toEqual(['first', 'later']);
    expect(ids(changes.latest(1))).toEqual(['later']);
    vi.setSystemTime(START + SENT_MEMORY_MS + 5);
    expect(ids(changes.latest(10))).toEqual(['later']);
  });

  it('writes a long queue going out once in a while, and what is left when asked', () => {
    const changes = new SentChanges(storage);
    for (let index = 0; index < 100; index += 1) {
      changes.add(edit(`e${index}`, `c${index}`));
      vi.advanceTimersByTime(20);
    }
    expect(writes).toBeLessThanOrEqual(3);
    changes.store();
    expect(stored).toHaveLength(100);
    changes.store();
    expect(writes).toBeLessThanOrEqual(4);
  });

  it('starts with what the device kept, other tabs’ changes too', () => {
    new SentChanges(storage).add(edit('here', 'a'));
    stored = [...stored, sent('other tab', 'b', START)];
    const reloaded = new SentChanges(storage);
    expect(ids(reloaded.latest(10))).toEqual(['other tab', 'here']);
    reloaded.add(edit('again', 'a'));
    expect(ids(stored)).toEqual(['other tab', 'again']);
  });
});
