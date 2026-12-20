import { describe, expect, it } from 'vitest';
import type { ViewOptions } from '../types/table';
import {
  cellColor, colorRuleHolds, colorRulesOf, colorRulesText, viewColorRules,
  type ColorRule,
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

describe('color rules as a view keeps them', () => {
  it('are stored as JSON, blank conditions left out, and read back the same', () => {
    const text = colorRulesText([...rules, { when: '  ', color: 'blue' }]);
    const options = withColumnOption(NO_OPTIONS, 'column_colors', 'status', text);
    expect(colorRulesOf(options, 'status')).toEqual(rules);
    expect(colorRulesText([{ when: ' ', color: 'red' }])).toBeNull();
  });

  it('are removed with null, leaving other columns’ rules', () => {
    const both = withColumnOption(withColumnOption(NO_OPTIONS, 'column_colors', 'a', colorRulesText(rules)), 'column_colors', 'b', colorRulesText(rules));
    const onlyB = withColumnOption(both, 'column_colors', 'a', null);
    expect(Object.keys(onlyB.column_colors ?? {})).toEqual(['b']);
    expect([...viewColorRules(onlyB).keys()]).toEqual(['b']);
  });

  it('skip what cannot be read (unknown colors, broken JSON) instead of failing', () => {
    expect(colorRulesOf({ column_colors: { a: '[{"when":">0","color":"magenta"},{"when":">1","color":"red"}]' } }, 'a'))
      .toEqual([{ when: '>1', color: 'red' }]);
    expect(colorRulesOf({ column_colors: { a: '{broken' } }, 'a')).toEqual([]);
    expect(viewColorRules({ column_colors: { a: '[]' } }).size).toBe(0);
  });
});
