import { describe, expect, it } from 'vitest';
import type { ViewOptions } from '../types/table';
import {
  cellColor, colorRuleHolds, columnColorsOf, columnColorsText, scaleRange, scaleShade, viewColumnColors,
  type ColorRule, type ColumnColors,
} from './viewColors';
import { withColumnOption } from './viewColumnOptions';

const NO_OPTIONS: ViewOptions = {};

const rules: ColorRule[] = [
  { when: '>100', color: 'green' },
  { when: 'in blocked|late', color: 'red' },
  { when: 'empty', color: 'gray' },
  { when: '>0', color: 'yellow' },
];

describe('colors of cells by their values', () => {
  it('takes the first rule that holds, as Sheets does', () => {
    expect(cellColor(rules, 150, {})).toBe('green');
    expect(cellColor(rules, '150', {})).toBe('green');
    expect(cellColor(rules, 50, {})).toBe('yellow');
    expect(cellColor(rules, 'Late', {})).toBe('red');
    expect(cellColor(rules, -1, {})).toBeUndefined();
  });

  it('colors an empty cell only by a rule about emptiness', () => {
    expect(cellColor(rules, '', {})).toBe('gray');
    expect(cellColor(rules, null, {})).toBe('gray');
    expect(cellColor([{ when: '>0', color: 'green' }], '', {})).toBeUndefined();
    expect(colorRuleHolds('not empty', '', {})).toBe(false);
    expect(colorRuleHolds('not empty', 'x', {})).toBe(true);
    expect(colorRuleHolds('required', undefined, {})).toBe(false);
  });

  it('understands the rest of the rule language: dates, text, formulas of the row', () => {
    expect(colorRuleHolds('<today', '2000-01-01', {})).toBe(true);
    expect(colorRuleHolds('>today', '2000-01-01', {})).toBe(false);
    expect(colorRuleHolds('contains urgent', 'Very URGENT task', {})).toBe(true);
    expect(colorRuleHolds('value > _.budget', 120, { budget: 100 })).toBe(true);
    expect(colorRuleHolds('>0 and <10', 5, {})).toBe(true);
  });

  it('never colors by a condition that does not parse', () => {
    expect(colorRuleHolds('>', 5, {})).toBe(false);
  });
});

describe('colors as a view keeps them', () => {
  it('are stored as JSON, blank conditions left out, and read back the same', () => {
    const text = columnColorsText({ rules: [...rules, { when: '  ', color: 'blue' }] });
    const options = withColumnOption(NO_OPTIONS, 'column_colors', 'status', text);
    expect(columnColorsOf(options, 'status')).toEqual({ rules });
    expect(columnColorsText({ rules: [{ when: ' ', color: 'red' }] })).toBeNull();
  });

  it('keep a color scale, also without rules', () => {
    const colors: ColumnColors = { rules: [], scale: { low: 'red', high: 'green' } };
    const options = withColumnOption(NO_OPTIONS, 'column_colors', 'score', columnColorsText(colors));
    expect(columnColorsOf(options, 'score')).toEqual(colors);
    expect([...viewColumnColors(options).keys()]).toEqual(['score']);
  });

  it('are removed with null, leaving other columns’ colors', () => {
    const text = columnColorsText({ rules });
    const both = withColumnOption(withColumnOption(NO_OPTIONS, 'column_colors', 'a', text), 'column_colors', 'b', text);
    const onlyB = withColumnOption(both, 'column_colors', 'a', null);
    expect(Object.keys(onlyB.column_colors ?? {})).toEqual(['b']);
    expect([...viewColumnColors(onlyB).keys()]).toEqual(['b']);
  });

  it('skip what cannot be read (unknown colors, broken JSON, a list of rules alone) instead of failing', () => {
    expect(columnColorsOf({ column_colors: { a: '[{"when":">0","color":"magenta"},{"when":">1","color":"red"}]' } }, 'a'))
      .toEqual({ rules: [{ when: '>1', color: 'red' }] });
    expect(columnColorsOf({ column_colors: { a: '{"rules":[],"scale":{"low":"red","high":"pink"}}' } }, 'a')).toEqual({ rules: [] });
    expect(columnColorsOf({ column_colors: { a: '{broken' } }, 'a')).toEqual({ rules: [] });
    expect(viewColumnColors({ column_colors: { a: '[]' } }).size).toBe(0);
  });
});

describe('color scales', () => {
  const scale = { low: 'red', high: 'green' } as const;

  it('span the lowest to the highest number, numbers written as text too', () => {
    expect(scaleRange([3, '10', 'abc', null, 5])).toEqual({ min: 3, max: 10 });
  });

  it('have nothing to shade with fewer than two different numbers', () => {
    expect(scaleRange([4, 4, 'x'])).toBeNull();
    expect(scaleRange([])).toBeNull();
  });

  it('mix the high color into the low one by the number\'s place, in steps of 5%', () => {
    const range = { min: 0, max: 100 };
    expect(scaleShade(scale, 0, range)).toBe('color-mix(in oklab, var(--cell-green) 0%, var(--cell-red))');
    expect(scaleShade(scale, 100, range)).toBe('color-mix(in oklab, var(--cell-green) 100%, var(--cell-red))');
    expect(scaleShade(scale, 52, range)).toBe('color-mix(in oklab, var(--cell-green) 50%, var(--cell-red))');
  });

  it('leave other values unshaded', () => {
    expect(scaleShade(scale, 'abc', { min: 0, max: 1 })).toBeUndefined();
    expect(scaleShade(scale, 5, null)).toBeUndefined();
  });
});
