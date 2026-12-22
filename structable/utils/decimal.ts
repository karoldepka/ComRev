/**
 * Exact decimal arithmetic for the numbers people type: 0.1 + 0.2 is 0.3, 19.99 * 3 is 59.97, ROUND(2.675, 2) is 2.68.
 *
 * Numbers live as JS numbers (in cells, in IndexedDB, as JSON numbers on the server), which keep any decimal of up to
 * 15 significant digits exactly as typed. Calculations here take each number as the decimal it is written as (its
 * shortest form: String(0.1) is "0.1", not the binary fraction near it), compute exactly with bignumber.js, and give a
 * JS number back. A result that does not end (1/3) is kept to 40 decimals before it becomes a number.
 * Not finite (NaN, ±Infinity, e.g. after a division by 0): the plain JS result, so callers report it as before.
 * Whole numbers with a whole result: the plain JS result too, which is exact up to 2^53 (and many times faster).
 */
import BigNumber from 'bignumber.js';

/** Digits a JS number keeps of any decimal (DBL_DIG); Sheets and Excel show and compare results at as many. */
export const SIGNIFICANT_DIGITS = 15;

/** Decimals kept of a result that does not end (a division, a square root, a negative power). */
const DECIMAL_PLACES = 40;

const Decimal = BigNumber.clone({
  DECIMAL_PLACES,
  ROUNDING_MODE: BigNumber.ROUND_HALF_UP,
  // Never "1e+21" in toString/toFixed: digits as they are.
  EXPONENTIAL_AT: 1e9,
  // A whole power keeps more digits than any JS number (so 1.1 ^ 100000 does not grow to 100 000 digits).
  POW_PRECISION: DECIMAL_PLACES,
});

/** The exact decimal a number is written as ("0.1" for 0.1); numeric text as it reads. NaN when it is not one. */
export function decimalOf(value: number | string): BigNumber {
  return new Decimal(typeof value === 'number' ? String(value) : value.trim());
}

/** The JS number nearest the decimal. */
const numberOf = (decimal: BigNumber): number => decimal.toNumber();

type Operation = (left: BigNumber, right: BigNumber) => BigNumber;

/** `operation` on the decimals of two numbers; `plain`, the same in JS, where that is exact or either is not finite. */
function exactly(left: number, right: number, operation: Operation, plain: (left: number, right: number) => number): number {
  const plainResult = plain(left, right);
  if (!Number.isFinite(left) || !Number.isFinite(right) || [left, right, plainResult].every(Number.isSafeInteger)) return plainResult;
  return numberOf(operation(decimalOf(left), decimalOf(right)));
}

export const plus = (left: number, right: number): number => exactly(left, right, (a, b) => a.plus(b), (a, b) => a + b);
export const minus = (left: number, right: number): number => exactly(left, right, (a, b) => a.minus(b), (a, b) => a - b);
export const times = (left: number, right: number): number => exactly(left, right, (a, b) => a.times(b), (a, b) => a * b);

/** left / right; by 0 as JS divides (±Infinity, or NaN for 0 / 0). */
export function dividedBy(left: number, right: number): number {
  if (right === 0) return left / right;
  return exactly(left, right, (a, b) => a.dividedBy(b), (a, b) => a / b);
}

/** The remainder with the dividend's sign, as JS `%` (5.5 % 2 is 1.5; -7 % 3 is -1). */
export function remainder(left: number, right: number): number {
  if (right === 0) return left % right;
  return exactly(left, right, (a, b) => a.modulo(b), (a, b) => a % b);
}

/** The remainder with the divisor's sign, as Sheets' MOD (MOD(-7, 3) is 2). */
export function floorModulo(left: number, right: number): number {
  if (right === 0) return Number.NaN;
  return exactly(left, right, (a, b) => {
    const rest = a.modulo(b);
    return !rest.isZero() && rest.isNegative() !== b.isNegative() ? rest.plus(b) : rest;
  }, (a, b) => a - b * Math.floor(a / b));
}

/** left / right rounded down to a whole number (jexl's `//`). */
export function floorDivision(left: number, right: number): number {
  if (right === 0) return Math.floor(left / right);
  return exactly(left, right, (a, b) => a.dividedBy(b).integerValue(BigNumber.ROUND_FLOOR), (a, b) => Math.floor(a / b));
}

/** base ^ exponent: exact for a whole exponent (1.1 ^ 2 is 1.21); otherwise as JS computes it (2 ^ 0.5). */
export function power(base: number, exponent: number): number {
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 10_000 || (base === 0 && exponent < 0)) return base ** exponent;
  return exactly(base, exponent, (a) => a.exponentiatedBy(exponent), (a, b) => a ** b);
}

/** The square root (exact where it ends: √0.0144 is 0.12); NaN below 0. */
export function squareRoot(value: number): number {
  if (!Number.isFinite(value) || value < 0) return Math.sqrt(value);
  return numberOf(decimalOf(value).squareRoot());
}

/** The sum of the numbers, exactly (0 for none). */
export function sum(values: readonly number[]): number {
  // Whole numbers whose sizes add up below 2^53: every total on the way is exact.
  const plainIsExact = values.every(Number.isSafeInteger) && Number.isSafeInteger(values.reduce((total, value) => total + Math.abs(value), 0));
  if (plainIsExact || !values.every(Number.isFinite)) return values.reduce((total, value) => total + value, 0);
  return numberOf(values.reduce((total, value) => total.plus(decimalOf(value)), new Decimal(0)));
}

/** The product of the numbers, exactly (1 for none). */
export function product(values: readonly number[]): number {
  if (!values.every(Number.isFinite)) return values.reduce((total, value) => total * value, 1);
  return numberOf(values.reduce((total, value) => total.times(decimalOf(value)), new Decimal(1)));
}

/** The mean of the numbers (NaN for none). */
export function average(values: readonly number[]): number {
  return values.length === 0 ? Number.NaN : dividedBy(sum(values), values.length);
}

export type RoundDirection = 'nearest' | 'up' | 'down';

/** Sheets' ways to round: half away from 0 (ROUND), away from 0 (ROUNDUP), towards 0 (ROUNDDOWN). */
const ROUNDING_MODES: Record<RoundDirection, BigNumber.RoundingMode> = {
  nearest: BigNumber.ROUND_HALF_UP,
  up: BigNumber.ROUND_UP,
  down: BigNumber.ROUND_DOWN,
};

/**
 * Rounds to `places` decimals (negative: to tens, hundreds…; a fraction is cut to a whole number), as the written
 * decimal: ROUND(2.675, 2) is 2.68 and ROUND(1.005, 2) is 1.01, where toFixed(2) gives 2.67 and 1.00.
 */
export function roundTo(value: number, places: number, direction: RoundDirection = 'nearest'): number {
  if (!Number.isFinite(value) || !Number.isFinite(places)) return Number.NaN;
  const shift = Math.trunc(places);
  return numberOf(decimalOf(value).shiftedBy(shift).integerValue(ROUNDING_MODES[direction]).shiftedBy(-shift));
}

/** The nearest multiple of `factor` up (CEILING) or down (FLOOR) from the value: CEILING(4.42, 0.05) is 4.45. */
export function toMultiple(value: number, factor: number, direction: 'up' | 'down'): number {
  if (factor === 0) return 0;
  const mode = direction === 'up' ? BigNumber.ROUND_CEIL : BigNumber.ROUND_FLOOR;
  return exactly(value, factor, (a, b) => a.dividedBy(b).integerValue(mode).times(b), (a, b) => (direction === 'up' ? Math.ceil(a / b) : Math.floor(a / b)) * b);
}

/**
 * A calculated number as Sheets and Excel give it: at 15 significant digits, so what only the last binary digits make
 * goes (1/3 * 3 is 1, not 0.9999999999999999). Whole numbers and those not finite: as they are.
 */
export function cleanResult(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value)) return value;
  return Number(value.toPrecision(SIGNIFICANT_DIGITS));
}

/**
 * Whether a JS number keeps every digit of this decimal text times 10^exponent ("0.1", "1234.5678": yes;
 * "12345678901234567890", a 17-digit price: no, it would be stored with other digits). The text: a plain number
 * ("-1234.5", "1e6").
 */
export function keepsAllDigits(plainText: string, exponent = 0): boolean {
  const decimal = decimalOf(plainText).shiftedBy(exponent);
  if (!decimal.isFinite()) return false;
  const number = decimal.toNumber();
  return Number.isFinite(number) && decimalOf(number).isEqualTo(decimal);
}

/** A number's digits written out, without an exponent: 12345678901234567000, 0.0000001. */
export const plainDigits = (value: number): string => (Number.isFinite(value) ? decimalOf(value).toString() : String(value));

/** The decimal text times 10^exponent, as a number: "57" at -2 is 0.57 (not 0.5700000000000001). */
export function scaledNumber(plainText: string, exponent: number): number {
  return numberOf(decimalOf(plainText).shiftedBy(exponent));
}
