import { describe, expect, it, vi } from 'vitest';

import {
  formatCategories,
  mantrasFromRows,
  parseCategories,
  toMconRow,
} from '../slides/mcon-rows';
import snapshot from '../slides/mcon.snapshot.json';

describe('mcon categories text', () => {
  it('parses comma-separated names with optional intensity', () => {
    expect(parseCategories('Motivation, efficiency 50%,  ,inspiration')).toEqual({
      motivation: {},
      efficiency: { intensityPercent: 50 },
      inspiration: {},
    });
  });

  it('accepts arrays and treats blank or non-text values as no categories', () => {
    expect(parseCategories(['clarity'])).toEqual({ clarity: {} });
    expect(parseCategories(' , ')).toBeUndefined();
    expect(parseCategories(null)).toBeUndefined();
    expect(parseCategories(42)).toBeUndefined();
  });

  it('formats back to the text it parses from', () => {
    const text = 'motivation, efficiency 50%';
    expect(formatCategories(parseCategories(text))).toBe(text);
    expect(formatCategories(undefined)).toBe('');
  });
});

describe('mcon rows', () => {
  it('keeps only mantra fields with text, and normalizes categories', () => {
    expect(
      toMconRow({
        id: 'row1',
        full_name: 'be good at\nfigureouting',
        author: 'Someone',
        style: '   ',
        categories: 'Motivation,inspiration',
        when_created: '2026-10-21T00:00:00Z',
        classes: [],
      }),
    ).toEqual({
      id: 'row1',
      full_name: 'be good at\nfigureouting',
      author: 'Someone',
      categories: 'motivation, inspiration',
    });
  });

  it('rejects rows without an id or mantra text', () => {
    expect(toMconRow({ id: 'row1', full_name: '  ' })).toBeNull();
    expect(toMconRow({ full_name: 'Smile :-)' })).toBeNull();
  });

  it('builds the title-keyed map in row order, first duplicate wins', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mantras = mantrasFromRows([
      { id: 'a', full_name: 'Use Kanban', categories: 'motivation 50%' },
      { id: 'b', full_name: 'toString', examples: 'not a prototype key' },
      { id: 'c', full_name: 'Use Kanban', author: 'duplicate' },
      { id: 'd', full_name: '' },
    ]);
    expect(Object.keys(mantras)).toEqual(['Use Kanban', 'toString']);
    expect(mantras['Use Kanban']).toEqual({ categories: { motivation: { intensityPercent: 50 } } });
    expect(mantras.toString).toEqual({ examples: 'not a prototype key' });
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('bundles the snapshot in canonical form, so mcon:pull diffs stay meaningful', () => {
    expect(snapshot.rows.length).toBeGreaterThan(0);
    for (const row of snapshot.rows) expect(toMconRow(row)).toEqual(row);
  });
});
