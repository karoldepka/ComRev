import { describe, expect, it } from 'vitest';
import { compileFormula, formulaError } from './formula';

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
