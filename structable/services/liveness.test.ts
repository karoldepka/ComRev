import { Subject } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { liveness } from './liveness';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('the server is there as long as it says something now and then', () => {
  const heard$ = new Subject<void>();
  const told: boolean[] = [];
  const subscription = liveness(heard$).subscribe((isLive) => told.push(isLive));
  for (let beat = 0; beat < 5; beat += 1) {
    vi.advanceTimersByTime(20_000);
    heard$.next();
  }
  expect(told).toEqual([true]);
  vi.advanceTimersByTime(60_000);
  expect(told).toEqual([true, false]);
  heard$.next();
  expect(told).toEqual([true, false, true]);
  subscription.unsubscribe();
});
