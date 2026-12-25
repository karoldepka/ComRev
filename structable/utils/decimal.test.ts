import { describe, expect, it } from 'vitest';
import {
  average, cleanResult, dividedBy, floorDivision, floorModulo, keepsAllDigits, minus, plainDigits, plus, power, product,
  remainder, roundTo, scaledNumber, squareRoot, sum, times, toMultiple,
} from './decimal';

describe('arithmetic on the decimals as written', () => {
  it('adds, subtracts and multiplies exactly where binary numbers are off', () => {
    expect(0.1 + 0.2).not.toBe(0.3); // why this file exists
    expect(plus(0.1, 0.2)).toBe(0.3);
    expect(minus(0.3, 0.1)).toBe(0.2);
    expect(times(19.99, 3)).toBe(59.97);
    expect(times(1.1, 1.1)).toBe(1.21);
    expect(plus(1e21, 1)).toBe(1e21 + 1); // past what a number keeps: the nearest number
  });

  it('divides exactly where the quotient ends, and keeps 40 decimals where it does not', () => {
    expect(dividedBy(0.3, 0.1)).toBe(3);
    expect(dividedBy(1, 3)).toBe(1 / 3);
    expect(dividedBy(2, 0)).toBe(Infinity);
    expect(Number.isNaN(dividedBy(0, 0))).toBe(true);
  });

  it('takes remainders with the sign of the dividend (%) or of the divisor (MOD)', () => {
    expect(remainder(5.5, 2)).toBe(1.5);
    expect(remainder(0.3, 0.1)).toBe(0);
    expect(remainder(-7, 3)).toBe(-1);
    expect(floorModulo(-7, 3)).toBe(2);
    expect(floorModulo(7, -3)).toBe(-2);
    expect(floorModulo(1.1, 0.5)).toBe(0.1);
    expect(floorDivision(0.3, 0.1)).toBe(3);
    expect(floorDivision(-7, 2)).toBe(-4);
  });

  it('raises to whole powers exactly, and to others as JS does', () => {
    expect(power(1.1, 2)).toBe(1.21);
    expect(power(0.1, 3)).toBe(0.001);
    expect(power(2, -2)).toBe(0.25);
    expect(power(2, 0.5)).toBe(Math.SQRT2);
    expect(power(0, -1)).toBe(Infinity);
    expect(squareRoot(0.0144)).toBe(0.12);
    expect(Number.isNaN(squareRoot(-1))).toBe(true);
  });

  it('sums, multiplies and averages lists exactly', () => {
    expect(sum([0.1, 0.2, 0.3])).toBe(0.6);
    expect(sum(Array.from({ length: 10 }, () => 0.1))).toBe(1);
    expect(sum([])).toBe(0);
    expect(product([0.1, 0.2])).toBe(0.02);
    expect(average([0.1, 0.2])).toBe(0.15);
    expect(Number.isNaN(average([]))).toBe(true);
    expect(sum([1, Infinity])).toBe(Infinity);
    expect(sum([1, 2, 3])).toBe(6);
    // The total passes 2^53 on the way: still exact.
    expect(sum([Number.MAX_SAFE_INTEGER, 2, -Number.MAX_SAFE_INTEGER])).toBe(2);
  });

  it('rounds the decimal written, as Sheets does', () => {
    expect(Math.round(1.005 * 100) / 100).toBe(1); // binary rounding
    expect(roundTo(2.675, 2)).toBe(2.68);
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(roundTo(-2.5, 0)).toBe(-3);
    expect(roundTo(1234.5, -2)).toBe(1200);
    expect(roundTo(2.5, 0.9)).toBe(3); // a fraction of places is cut
    expect(roundTo(1.21, 1, 'up')).toBe(1.3);
    expect(roundTo(-1.29, 1, 'down')).toBe(-1.2);
    expect(toMultiple(4.42, 0.05, 'up')).toBe(4.45);
    expect(toMultiple(4.42, 0.05, 'down')).toBe(4.4);
  });
});

describe('results and typed numbers', () => {
  it('gives calculated numbers at 15 significant digits, whole ones as they are', () => {
    expect(cleanResult(0.9999999999999999)).toBe(1);
    expect(cleanResult(0.30000000000000004)).toBe(0.3);
    expect(cleanResult(1 / 3)).toBe(0.333333333333333);
    expect(cleanResult(2 ** 60)).toBe(2 ** 60);
    expect(cleanResult(Infinity)).toBe(Infinity);
  });

  it('tells which decimals a number keeps in full', () => {
    expect(keepsAllDigits('0.1')).toBe(true);
    expect(keepsAllDigits('123456789012345')).toBe(true);
    expect(keepsAllDigits('1234567890.12345')).toBe(true);
    expect(keepsAllDigits('12345678901234567890')).toBe(false);
    expect(keepsAllDigits('0.12345678901234567891')).toBe(false);
    expect(keepsAllDigits('7', -2)).toBe(true);
    expect(keepsAllDigits('1e400')).toBe(false);
  });

  it('scales typed decimals exactly and writes numbers out in full', () => {
    expect(57 * 0.01).not.toBe(0.57);
    expect(scaledNumber('57', -2)).toBe(0.57);
    expect(scaledNumber('-12.5', -2)).toBe(-0.125);
    expect(plainDigits(1.2345678901234568e19)).toBe('12345678901234567000');
    expect(plainDigits(1e-7)).toBe('0.0000001');
  });
});
