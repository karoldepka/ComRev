/**
 * Numbers as people type or paste them (as Sheets reads them): "1234.5", "1 234,5", "1,234.56", "1.234,56",
 * "1'234", "25%" (0.25), "$1,234", "1 234,50 zł", "EUR 12", "-$5", "(42)" (-42), "1e6".
 * Taken as the decimal typed (7% is 0.07 exactly); one with more digits than a number keeps (a 20-digit id) is
 * refused rather than saved with other digits.
 */
import { keepsAllDigits, plainDigits, scaledNumber, SIGNIFICANT_DIGITS } from '../utils/decimal';

/** The viewer's decimal separator ('.' or ','). */
export function localeDecimalSeparator(): string {
  return new Intl.NumberFormat().formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';
}

const CURRENCY_SIGN = /^(?:[$€£¥₹₩₽₺₪₫₴¢]|zł|kr|Kč|Fr|R\$|[A-Za-z]{3})|(?:[$€£¥₹₩₽₺₪₫₴¢]|zł|kr|Kč|Fr|[A-Za-z]{3})$/;
const PLAIN_NUMBER = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

let currencyCodes: Set<string> | null | undefined;

/** The currency codes the browser knows; null where it cannot list them (then any well-formed code it can show). */
function knownCurrencyCodes(): Set<string> | null {
  const list = (Intl as { supportedValuesOf?: (key: 'currency') => string[] }).supportedValuesOf;
  return list ? new Set(list('currency')) : null;
}

function canShowCurrency(code: string): boolean {
  try {
    new Intl.NumberFormat(undefined, { style: 'currency', currency: code });
    return true;
  } catch {
    return false;
  }
}

/** Whether `code` is a currency the browser knows (any case): ISO 4217 codes such as USD, EUR, PLN. */
export function isCurrencyCode(code: string): boolean {
  if (!/^[A-Za-z]{3}$/.test(code)) return false;
  if (currencyCodes === undefined) currencyCodes = knownCurrencyCodes();
  return currencyCodes ? currencyCodes.has(code.toUpperCase()) : canShowCurrency(code);
}

/** Text without one currency sign or code at its start or end (letters only when they are a real currency code). */
function withoutCurrency(text: string): string {
  const match = CURRENCY_SIGN.exec(text);
  if (!match) return text;
  if (/^[A-Za-z]{3}$/.test(match[0]) && !isCurrencyCode(match[0])) return text;
  return match.index === 0 ? text.slice(match[0].length) : text.slice(0, match.index);
}

/** Thousands groups as people write them: a first group of 1-3 digits, then groups of exactly 3. */
const grouped = (parts: string[]): boolean =>
  /^\d{1,3}$/.test(parts[0]) && parts.slice(1).every((part) => /^\d{3}$/.test(part));

/**
 * Digits with thousands and decimal separators, as a plain number's text ("1.234,5" → "1234.5"); null when the
 * separators group nothing ("12,34,56", "1..2"): that is not a number, not a number with the separators dropped.
 */
function withPlainSeparators(digits: string, decimalSeparator: string): string | null {
  const noApostrophes = digits.replace(/(?<=\d)['’](?=\d)/g, '');
  const [mantissa, ...exponent] = noApostrophes.split(/[eE]/);
  const lastComma = mantissa.lastIndexOf(',');
  const lastDot = mantissa.lastIndexOf('.');
  const plain = (text: string) => (exponent.length > 0 ? `${text}e${exponent.join('e')}` : text);
  if (lastComma >= 0 && lastDot >= 0) {
    const decimal = lastComma > lastDot ? ',' : '.';
    const grouping = decimal === ',' ? '.' : ',';
    const [integer, ...fraction] = mantissa.split(decimal);
    if (fraction.length !== 1 || !/^\d*$/.test(fraction[0])) return null;
    const groups = integer.split(grouping);
    if (groups.length > 1 && !grouped(groups)) return null;
    return plain(`${groups.join('')}.${fraction[0]}`);
  }
  const separator = lastComma >= 0 ? ',' : lastDot >= 0 ? '.' : null;
  if (!separator) return noApostrophes;
  const parts = mantissa.split(separator);
  // Several of one kind: thousands ("1,234,567"). One comma: a decimal one, unless the viewer writes decimals with a
  // dot and it groups thousands ("1,234"). One dot: always a decimal one.
  if (parts.length > 2) return grouped(parts) ? plain(parts.join('')) : null;
  if (separator === ',' && decimalSeparator === '.' && /^\d{1,3},\d{3}$/.test(mantissa)) return plain(parts.join(''));
  return plain(parts.join('.'));
}

/** Typed text as a number (null for blank text), or why it is none. */
export type TypedNumber =
  | { ok: true; value: number | null }
  | { ok: false; problem: 'not a number' }
  /** `nearest`: what it would be saved as. */
  | { ok: false; problem: 'too many digits'; nearest: number };

const NOT_A_NUMBER = { ok: false, problem: 'not a number' } as const;

/** How typed numbers can be written, for when one is not understood. */
export const NUMBER_EXAMPLES = 'try 1234.5, 1 234,5, 25% or $12.50';

/** The number in typed text; null for blank text; undefined when it is not a number (or not one a number keeps). */
export function parseTypedNumber(text: string, decimalSeparator = localeDecimalSeparator()): number | null | undefined {
  const read = readTypedNumber(text, decimalSeparator);
  return read.ok ? read.value : undefined;
}

/** Why typed text is not a number, in words for the person who typed it. */
export function typedNumberProblem(text: string, read: Exclude<TypedNumber, { ok: true }>): string {
  const typed = `"${text.trim()}"`;
  if (read.problem === 'not a number') return `${typed} is not a number — ${NUMBER_EXAMPLES}`;
  return `${typed} has more digits than a number keeps (${SIGNIFICANT_DIGITS}): it would be saved as ${plainDigits(read.nearest)}. `
    + 'Shorten it, or keep it in a text column (e.g. for an id or a card number)';
}

/** Typed text as a number, as Sheets reads it (see the top of this file). */
export function readTypedNumber(text: string, decimalSeparator = localeDecimalSeparator()): TypedNumber {
  let rest = text.replace(/\s/g, ''); // \s includes the non-breaking space
  if (rest === '') return { ok: true, value: null };
  let sign = 1;
  const parenthesized = /^\((.*)\)$/.exec(rest);
  if (parenthesized) { sign = -1; rest = parenthesized[1]; }
  let exponent = 0;
  if (rest.endsWith('%')) { exponent = -2; rest = rest.slice(0, -1); }
  // One sign, before or after a currency: "-$5", "$-5".
  let signed = false;
  const takeSign = () => {
    if (signed || !/^[+-]/.test(rest)) return;
    // Parentheses already say negative ("(-42)" is -42, not +42): an explicit minus inside them says it again.
    if (rest.startsWith('-') && !parenthesized) sign = -sign;
    rest = rest.slice(1);
    signed = true;
  };
  takeSign();
  rest = withoutCurrency(rest);
  takeSign();
  const plain = withPlainSeparators(rest, decimalSeparator);
  if (plain === null || !PLAIN_NUMBER.test(plain)) return NOT_A_NUMBER;
  const digits = sign < 0 ? `-${plain}` : plain;
  const value = scaledNumber(digits, exponent);
  if (!Number.isFinite(value)) return NOT_A_NUMBER;
  return keepsAllDigits(digits, exponent) ? { ok: true, value } : { ok: false, problem: 'too many digits', nearest: value };
}
