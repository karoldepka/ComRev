import { describe, expect, it } from 'vitest';
import { recentSent, SENT_MEMORY_MS } from './sentChanges';
import type { SentChange } from './syncClient';

const sent = (id: string, column: string, sentAt: number): SentChange => ({
  change: { id, target: `patch_cell:t:r:${column}`, description: '', enqueued_at: 0, kind: 'patch_cell', data: {} }, sentAt,
});
const ids = (entries: SentChange[]) => entries.map((entry) => entry.change.id);

describe('recentSent', () => {
  it('keeps of each cell only the last edit', () => {
    const entries = [sent('first', 'notes', 1), sent('other cell', 'done', 2), sent('second', 'notes', 3)];
    expect(ids(recentSent(entries, 10, 100))).toEqual(['other cell', 'second']);
  });

  it('keeps the newest ones, and forgets those sent long ago', () => {
    const entries = [sent('a', 'a', 1), sent('b', 'b', 2), sent('c', 'c', 3)];
    expect(ids(recentSent(entries, 10, 2))).toEqual(['b', 'c']);
    expect(ids(recentSent(entries, SENT_MEMORY_MS + 2, 100))).toEqual(['c']);
  });
});
