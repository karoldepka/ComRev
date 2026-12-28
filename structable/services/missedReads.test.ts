import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissedReads } from './missedReads';

const NO_ANSWER = 'list_repos — no answer after 45 s';

function setUp({ isSeen = () => true }: { isSeen?: () => boolean } = {}) {
  const onAnswered = vi.fn();
  const reads = new MissedReads(onAnswered, isSeen);
  let isBehind = false;
  reads.isBehind$.subscribe((value) => { isBehind = value; });
  return { reads, onAnswered, isBehind: () => isBehind };
}

describe('reads the server did not answer', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('are asked again until it answers, then the pages read anew', async () => {
    const { reads, onAnswered, isBehind } = setUp();
    const ask = vi.fn().mockRejectedValueOnce(NO_ANSWER).mockRejectedValueOnce(NO_ANSWER).mockResolvedValue('rows');
    reads.add('/rows', ask);
    expect(isBehind()).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect([ask.mock.calls.length, onAnswered.mock.calls.length]).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(4_000 + 8_000);
    expect([ask.mock.calls.length, onAnswered.mock.calls.length, isBehind()]).toEqual([3, 1, false]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('are asked again after an expired sign-in too, but not when the server says no', async () => {
    const { reads, onAnswered, isBehind } = setUp();
    const expired = vi.fn().mockRejectedValueOnce('status: Unauthenticated, message: "expired"').mockResolvedValue('rows');
    const refused = vi.fn().mockRejectedValue('status: PermissionDenied, message: "not shared with you"');
    reads.add('/refused', refused);
    reads.add('/expired', expired);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([refused.mock.calls.length, expired.mock.calls.length, onAnswered.mock.calls.length, isBehind()]).toEqual([1, 2, 1, false]);
  });

  it('one that never works does not hold the others back', async () => {
    const { reads, onAnswered, isBehind } = setUp();
    reads.add('/broken', vi.fn().mockRejectedValue('HTTP 500: a fault'));
    reads.add('/rows', vi.fn().mockResolvedValue('rows'));
    await vi.advanceTimersByTimeAsync(2_000 + 4_000);
    expect([onAnswered.mock.calls.length, isBehind()]).toEqual([1, true]);
  });

  it('are left alone once a page has the answer', async () => {
    const { reads, onAnswered, isBehind } = setUp();
    const ask = vi.fn().mockResolvedValue('rows');
    reads.add('/rows', ask);
    reads.answered('/rows');
    await vi.advanceTimersByTimeAsync(60_000);
    expect([ask.mock.calls.length, onAnswered.mock.calls.length, isBehind()]).toEqual([0, 0, false]);
  });

  it('wait in a tab in the background until it is looked at', async () => {
    let seen = false;
    const { reads, onAnswered } = setUp({ isSeen: () => seen });
    const ask = vi.fn().mockResolvedValue('rows');
    reads.add('/rows', ask);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).not.toHaveBeenCalled();
    seen = true;
    reads.hurry();
    await vi.advanceTimersByTimeAsync(0);
    expect(onAnswered).toHaveBeenCalledOnce();
  });
});
