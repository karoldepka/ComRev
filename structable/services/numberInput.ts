/**
 * Numbers as people type or paste them (as Sheets reads them): "1234.5", "1 234,5", "1,234.56", "1.234,56",
 * "1'234", "25%" (0.25), "$1,234", "1 234,50 zł", "EUR 12", "-$5", "(42)" (-42), "1e6".
 */

/** The viewer's decimal separator ('.' or ','). */
export function localeDecimalSeparator(): string {
  return new Intl.NumberFormat().formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';
}

const CURRENCY_SIGN = /^(?:[$€£¥₹₩₽₺₪₫₴¢]|zł|kr|Kč|Fr|R\$|[A-Z]{3})|(?:[$€£¥₹₩₽₺₪₫₴¢]|zł|kr|Kč|Fr|[A-Z]{3})$/;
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
  if (/^[A-Z]{3}$/.test(match[0]) && !isCurrencyCode(match[0])) return text;
  return match.index === 0 ? text.slice(match[0].length) : text.slice(0, match.index);
}

/** Digits with thousands and decimal separators, as a plain number's text ("1.234,5" → "1234.5"). */
function withPlainSeparators(digits: string, decimalSeparator: string): string {
  const noApostrophes = digits.replace(/(?<=\d)['’](?=\d)/g, '');
  const lastComma = noApostrophes.lastIndexOf(',');
  const lastDot = noApostrophes.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    const decimal = lastComma > lastDot ? ',' : '.';
    const grouping = decimal === ',' ? '.' : ',';
    return noApostrophes.split(grouping).join('').replace(decimal, '.');
  }
  const separator = lastComma >= 0 ? ',' : lastDot >= 0 ? '.' : null;
  if (!separator) return noApostrophes;
  const parts = noApostrophes.split(separator);
  // Several of one kind: thousands ("1,234,567"). One comma: a decimal one, unless the viewer writes decimals with a
  // dot and it groups thousands ("1,234"). One dot: always a decimal one.
  if (parts.length > 2) return parts.join('');
  if (separator === ',' && decimalSeparator === '.' && /^\d{1,3},\d{3}$/.test(noApostrophes)) return parts.join('');
  return parts.join('.');
}

/** The number in typed text; null for blank text; undefined when it is not a number. */
export function parseTypedNumber(text: string, decimalSeparator = localeDecimalSeparator()): number | null | undefined {
  let rest = text.replace(/\s/g, ''); // \s includes the non-breaking space
  if (rest === '') return null;
  let sign = 1;
  const parenthesized = /^\((.*)\)$/.exec(rest);
  if (parenthesized) { sign = -1; rest = parenthesized[1]; }
  let scale = 1;
  if (rest.endsWith('%')) { scale = 0.01; rest = rest.slice(0, -1); }
  // One sign, before or after a currency: "-$5", "$-5".
  let signed = false;
  const takeSign = () => {
    if (signed || !/^[+-]/.test(rest)) return;
    if (rest.startsWith('-')) sign = -sign;
    rest = rest.slice(1);
    signed = true;
  };
  takeSign();
  rest = withoutCurrency(rest);
  takeSign();
  const plain = withPlainSeparators(rest, decimalSeparator);
  if (!PLAIN_NUMBER.test(plain)) return undefined;
  const value = sign * Number(plain) * scale;
  // 0.07 for "7%", not 0.07000000000000001.
  const rounded = scale === 1 ? value : Number(value.toPrecision(15));
  return Number.isFinite(rounded) ? rounded : undefined;
}
