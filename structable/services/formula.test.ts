import { describe, expect, it } from 'vitest';
import { evaluateCellFormula, formulaOfCell, isCellFormula } from './cellFormula';
import { compileFormula, formulaError } from './formula';
import { compileSummary, summaryError } from './summaryFormula';

const evaluate = (text: string, row: Record<string, unknown> = {}) => compileFormula(text).evaluate(row);

describe('formulas as Sheets writes them', () => {
  it('reads TRUE and FALSE, in any case, as the logical values', () => {
    expect(evaluate('IF(_.done, TRUE, FALSE)', { done: 1 })).toBe(true);
    expect(evaluate('IF(_.done, true, False)', { done: 0 })).toBe(false);
    expect(evaluate('TEXTJOIN("-", TRUE, "a", "", "b")')).toBe('a-b');
    expect(formulaError('AND(TRUE, FALSE)')).toBeNull();
  });

  it('still reads a field named like them as the field', () => {
    expect(evaluate('_.TRUE + 1', { TRUE: 41 })).toBe(42);
    expect(compileFormula('_.FALSE').fieldIds).toEqual(['FALSE']);
  });

  it('still refuses other unknown names', () => {
    expect(formulaError('TRUEISH + 1')).toMatch(/unknown name "TRUEISH"/);
  });
});

describe('decimal arithmetic in formulas', () => {
  it('computes with the decimals as written', () => {
    expect(evaluate('0.1 + 0.2')).toBe(0.3);
    expect(evaluate('_.price * _.count', { price: 19.99, count: 3 })).toBe(59.97);
    expect(evaluate('_.price * _.count', { price: '19.99', count: '3' })).toBe(59.97);
    expect(evaluate('0.3 / 0.1')).toBe(3);
    expect(evaluate('1.1 ^ 2')).toBe(1.21);
    expect(evaluate('0.1 + 0.2 = 0.3')).toBe(true);
    expect(evaluate('IF(0.1 + 0.2 > 0.3, "more", "not more")')).toBe('not more');
  });

  it('gives results at 15 significant digits, as Sheets does', () => {
    expect(evaluate('1 / 3 * 3')).toBe(1);
    expect(evaluate('1 / 3')).toBe(0.333333333333333);
  });

  it('rounds and totals decimals as Sheets does', () => {
    expect(evaluate('ROUND(2.675, 2)')).toBe(2.68);
    expect(evaluate('ROUND(1.005, 2)')).toBe(1.01);
    expect(evaluate('ROUND(-2.5)')).toBe(-3);
    expect(evaluate('SUM(0.1, 0.2, 0.3)')).toBe(0.6);
    expect(evaluate('AVERAGE(0.1, 0.2)')).toBe(0.15);
    expect(evaluate('MEDIAN(0.1, 0.2)')).toBe(0.15);
    expect(evaluate('MOD(1.1, 0.5)')).toBe(0.1);
    expect(evaluate('CEILING(4.42, 0.05)')).toBe(4.45);
    expect(evaluate('FLOOR(0.3, 0.1)')).toBe(0.3);
  });

  it('keeps precedence, signs, blanks and joined text', () => {
    expect(evaluate('2 + 3 * 4 - 10 / 4')).toBe(11.5);
    expect(evaluate('-(0.1 + 0.2)')).toBe(-0.3);
    expect(evaluate('7 // 2')).toBe(3);
    expect(evaluate('_.a + _.b', { a: 5, b: '' })).toBe(5);
    expect(evaluate('"n: " + (0.1 + 0.2)')).toBe('n: 0.3');
    expect(evaluate('_.name + 1', { name: 'v' })).toBe('v1');
  });

  it('still refuses what is no number', () => {
    expect(() => evaluate('1 / 0')).toThrow(/not a number/);
    expect(() => evaluate('_.name * 2', { name: 'v' })).toThrow(/not a number/);
  });
});

describe('summaries over the rows of a view', () => {
  const rows = [
    { full_name: 'A', hours: 2, status: 'done', done: true },
    { full_name: 'B', hours: '3', status: 'Done', done: false },
    { full_name: 'C', hours: 5, status: 'open' },
    { full_name: '', hours: null },
  ];
  const summary = (text: string) => compileSummary(text).evaluate(rows);

  it('totals the rows as Sheets totals a range', () => {
    expect(summary('SUM(_.hours)')).toBe(10);
    expect(summary('ROUND(AVERAGE(_.hours), 2)')).toBe(3.33);
    expect(summary('MAX(_.hours) - MIN(_.hours)')).toBe(3);
    expect(summary('COUNTA(_.full_name)')).toBe(3);
  });

  it('counts and adds up the rows meeting a criterion (text without regard to case)', () => {
    expect(summary('COUNTIF(_.done)')).toBe(1);
    expect(summary('COUNTIF(_.status, "done")')).toBe(2);
    expect(summary('SUMIF(_.status, "done", _.hours)')).toBe(5);
    expect(summary('COUNTIF(_.hours, ">2")')).toBe(2);
    expect(summary('SUMIF(!_.done, _.hours)')).toBe(8);
    expect(summary('COUNTIF(_.done) & " of " & COUNTA(_.full_name)')).toBe('1 of 3');
  });

  it('totals decimals exactly', () => {
    const prices = [{ price: 0.1 }, { price: '0.2' }, { price: 19.99 }];
    expect(compileSummary('SUM(_.price)').evaluate(prices)).toBe(20.29);
    expect(compileSummary('SUM(_.price) * 3').evaluate(prices)).toBe(60.87);
  });

  it('refuses what is not a summary, saying why', () => {
    expect(summaryError('_.hours + 1')).toMatch(/outside a total/);
    expect(summaryError('1 + 1')).toMatch(/needs a total/);
    expect(summaryError('SUM(COUNT(_.hours))')).toMatch(/inside another total/);
    expect(summaryError('SUM(_.hours)')).toBeNull();
  });
});

describe('formulas typed into a cell', () => {
  it('computes them as a spreadsheet does', () => {
    expect(evaluateCellFormula('=0.1 + 0.2')).toEqual({ ok: true, formula: '=0.1 + 0.2', value: 0.3 });
    expect(evaluateCellFormula('=5,5 * 2')).toMatchObject({ ok: true, value: 11 });
    expect(evaluateCellFormula('=ROUND(19.99 * 1.23, 2)')).toMatchObject({ ok: true, value: 24.59 });
    expect(evaluateCellFormula('=-(2 + 3)')).toMatchObject({ ok: true, value: -5 });
    expect(evaluateCellFormula('="a" & "b"')).toMatchObject({ ok: true, value: 'ab' });
  });

  it('says why a formula has no value', () => {
    expect(evaluateCellFormula('=_.price * 2')).toMatchObject({ ok: false, error: expect.stringMatching(/another column/) });
    expect(evaluateCellFormula('=1 / 0')).toMatchObject({ ok: false });
    expect(evaluateCellFormula('=NOPE(1)')).toMatchObject({ ok: false, error: expect.stringMatching(/unknown function/) });
  });

  it('tells a formula from text starting with =', () => {
    expect(isCellFormula('=1+1')).toBe(true);
    expect(isCellFormula('= 2')).toBe(true);
    expect(isCellFormula('==')).toBe(false);
    expect(isCellFormula('a = b')).toBe(false);
  });

  it('shows a cell’s formula only while it still gives the cell’s value', () => {
    expect(formulaOfCell({ total: 4, total__formula: '=2*2' }, 'total')).toBe('=2*2');
    expect(formulaOfCell({ total: 5, total__formula: '=2*2' }, 'total')).toBeUndefined();
    expect(formulaOfCell({ total: 4 }, 'total')).toBeUndefined();
  });
});
