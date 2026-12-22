import { describe, expect, it } from 'vitest';
import { formatNumber as formatAs } from '../../services/viewFormats';
import { numberStatsTexts, selectionStats, selectionStatsText, STAT_KINDS } from './selectionStats';

const ALL = [...STAT_KINDS];

describe('the bottom bar\'s totals of selected cells', () => {
  it('count the filled cells and add up the numbers', () => {
    const stats = selectionStats([1, '2', '', null, 'abc']);
    expect(stats.count).toBe(3);
    expect(stats.totals).toHaveLength(1);
    expect(stats.totals[0].sum).toBe(3);
    expect(stats.totals[0].min).toBe(1);
    expect(stats.totals[0].max).toBe(2);
    expect(stats.words).toBe(1);
  });

  it('add decimals exactly', () => {
    expect(selectionStats([0.1, 0.2]).totals[0].sum).toBe(0.3);
    expect(selectionStats(['$0.10', '$0.20']).totals[0].sum).toBe(0.3);
    expect(selectionStats(['0.1h', '0.2h']).totals[0].sum).toBe(1080);
  });

  it('add durations apart from plain numbers', () => {
    const stats = selectionStats(['1h', '30m', 5]);
    expect(stats.totals.map((totals) => totals.count)).toEqual([1, 2]);
  });

  it('show plain numbers in the column\'s number format', () => {
    const euros = { style: 'currency', currency: 'EUR', decimals: 2 } as const;
    const texts = numberStatsTexts(selectionStats([1000, 234.5], (value) => formatAs(value, euros)), ['sum']);
    expect(texts).toEqual([`Sum ${formatAs(1234.5, euros)}`]);
  });

  it('say only the words of one cell, no totals', () => {
    expect(selectionStatsText(selectionStats(['two words']), ALL, true)).toBe('Words 2 · Characters 9');
  });
});
