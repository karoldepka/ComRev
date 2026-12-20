import { describe, expect, it } from 'vitest';
import { compileRule, describeFailures, ruleFailures, ruleOptions } from './validation';

/** Whether `value` passes `rule` (in a row `row`). */
const passes = (rule: string, value: unknown, row: Record<string, unknown> = {}) => {
  const compiled = compileRule(rule);
  if (!compiled.ok) throw new Error(compiled.error);
  return compiled.check(value, { row });
};

describe('validation rules', () => {
  it('compares numbers, dates and text', () => {
    expect(passes('>0', 5)).toBe(true);
    expect(passes('>0', '-1')).toBe(false);
    expect(passes('1..10', 10)).toBe(true);
    expect(passes('1..10', 11)).toBe(false);
    expect(passes('<today', '2000-01-01')).toBe(true);
    expect(passes('=done', 'Done')).toBe(true);
    expect(passes('>m', 'z')).toBe(true);
  });

  it('does not take text for a number or a date (it breaks a comparison with one)', () => {
    expect(passes('>0', 'abc')).toBe(false);
    expect(passes('<100', 'abc')).toBe(false);
    expect(passes('1..10', 'five')).toBe(false);
    expect(passes('>today', 'someday')).toBe(false);
    expect(passes('!=0', 'abc')).toBe(true);
  });

  it('lets an empty cell pass every rule but required (as spreadsheets do)', () => {
    expect(passes('>0', '')).toBe(true);
    expect(passes('required', '')).toBe(false);
    expect(passes('required', 'x')).toBe(true);
    expect(passes('empty', null)).toBe(true);
    expect(passes('not empty', '')).toBe(false);
    expect(compileRule('>0').ok && compileRule('>0')).toMatchObject({ judgesEmpty: false });
    expect(compileRule('not empty')).toMatchObject({ judgesEmpty: true });
  });

  it('combines clauses (and binds tighter than or) and reads the rest of the language', () => {
    expect(passes('>0 and <10', 5)).toBe(true);
    expect(passes('<0 or >10', 5)).toBe(false);
    expect(passes('<0 or >0, <10', 5)).toBe(true);
    expect(passes('in red|green', 'Green')).toBe(true);
    expect(passes('len<=3', 'abcd')).toBe(false);
    expect(passes('starts with A', 'Apple')).toBe(true);
    expect(passes('/^[a-z]+$/', 'abc')).toBe(true);
    expect(passes('email', 'someone@example.com')).toBe(true);
    expect(passes('value > _.min', 5, { min: 3 })).toBe(true);
    expect(ruleOptions('in red|green|blue')).toEqual(['red', 'green', 'blue']);
  });

  it('says what is wrong with a rule, and what a cell breaks, in words', () => {
    expect(compileRule('>')).toMatchObject({ ok: false });
    const failures = ruleFailures([{ scope: 'column', rule: '>0; Stars cannot be negative' }, { scope: 'row', rule: 'required' }], -2, {});
    expect(describeFailures(failures)).toBe('Stars cannot be negative');
  });
});
