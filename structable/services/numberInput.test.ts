import { describe, expect, it } from 'vitest';
import { parseTypedNumber } from './numberInput';

/** As typed by someone writing decimals with a dot (en) and with a comma (pl, de). */
const dot = (text: string) => parseTypedNumber(text, '.');
const comma = (text: string) => parseTypedNumber(text, ',');

describe('numbers as people type them', () => {
  it('reads plain numbers and blanks', () => {
    expect(dot('1234.5')).toBe(1234.5);
    expect(dot('-3')).toBe(-3);
    expect(dot('+7')).toBe(7);
    expect(dot('.5')).toBe(0.5);
    expect(dot('1e6')).toBe(1_000_000);
    expect(dot('  ')).toBeNull();
  });

  it('reads thousands separators of any kind', () => {
    expect(dot('1 234,5')).toBe(1234.5);
    expect(dot('1 234')).toBe(1234);
    expect(dot('1,234.56')).toBe(1234.56);
    expect(dot('1.234,56')).toBe(1234.56);
    expect(dot('1,234,567')).toBe(1_234_567);
    expect(dot('1.234.567')).toBe(1_234_567);
    expect(dot("1'234.5")).toBe(1234.5);
  });

  it('reads a lone comma by how the viewer writes decimals', () => {
    expect(dot('1,234')).toBe(1234);
    expect(comma('1,234')).toBe(1.234);
    expect(dot('1,5')).toBe(1.5);
    expect(comma('1,5')).toBe(1.5);
    expect(comma('1.5')).toBe(1.5);
  });

  it('reads percents as fractions', () => {
    expect(dot('25%')).toBe(0.25);
    expect(dot('7%')).toBe(0.07);
    expect(comma('12,5 %')).toBe(0.125);
    expect(dot('-3%')).toBe(-0.03);
  });

  it('reads money, its sign or code before or after', () => {
    expect(dot('$1,234')).toBe(1234);
    expect(dot('-$5')).toBe(-5);
    expect(dot('$-5')).toBe(-5);
    expect(comma('1 234,50 zł')).toBe(1234.5);
    expect(comma('12,99 €')).toBe(12.99);
    expect(dot('EUR 12')).toBe(12);
    expect(dot('12 PLN')).toBe(12);
    expect(dot('£0.99')).toBe(0.99);
  });

  it('reads accounting negatives in parentheses', () => {
    expect(dot('(42)')).toBe(-42);
    expect(dot('($1,000.50)')).toBe(-1000.5);
  });

  it('refuses what is not a number', () => {
    for (const text of ['abc', '12 apples', '1.2.3,4,5', 'ABC 12', '$', '%', '()', '--5', '1e', '12-3', 'Infinity', '1e999']) {
      expect(dot(text), text).toBeUndefined();
    }
  });
});
