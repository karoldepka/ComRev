import { describe, expect, it } from 'vitest';
import { timeAgo } from './timeAgo';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('timeAgo', () => {
  it('says how long ago in the largest unit that fits', () => {
    expect(timeAgo(NOW, NOW)).toBe('just now');
    expect(timeAgo(NOW - 59_000, NOW)).toBe('just now');
    expect(timeAgo(NOW - MINUTE, NOW)).toBe('1 min ago');
    expect(timeAgo(NOW - 59 * MINUTE, NOW)).toBe('59 min ago');
    expect(timeAgo(NOW - HOUR, NOW)).toBe('1 h ago');
    expect(timeAgo(NOW - 47 * HOUR, NOW)).toBe('47 h ago');
  });

  it('gives the date of what is older than two days', () => {
    const when = NOW - 72 * HOUR;
    expect(timeAgo(when, NOW)).toBe(new Date(when).toLocaleDateString());
  });

  it('takes a clock a little ahead as now, and an unknown time as nothing', () => {
    expect(timeAgo(NOW + 5_000, NOW)).toBe('just now');
    expect(timeAgo(NaN, NOW)).toBe('');
  });
});
