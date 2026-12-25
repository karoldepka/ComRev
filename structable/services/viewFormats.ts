/**
 * How a column's numbers are shown in a view (Sheets' Format → Number): plain with a set number of decimals,
 * percent (0.25 shows as 25%), currency, or scientific; with or without Swiss thousands separators (1'234'567.89), in the viewer's
 * locale for the rest. Only the display changes: the stored value, editing, sorting and formulas keep the number itself.
 *
 * A column's format is a setting of the view per column (services/viewColumnOptions.ts: `column_format__<column id>`
 * = the format as JSON), kept in the view's `view_options.column_formats`.
 */
import type { ViewOptions } from '../types/table';
import { keepsAllDigits } from '../utils/decimal';
import logger from '../utils/logger';
import { isCurrencyCode } from './numberInput';
import { columnOptionsOf } from './viewColumnOptions';
import { withSwissGrouping } from '../utils/formatting';

export { isCurrencyCode };

export const NUMBER_STYLES = ['number', 'percent', 'currency', 'scientific'] as const;
export type NumberStyle = typeof NUMBER_STYLES[number];

export type NumberFormat = {
  style: NumberStyle;
  /** Digits after the decimal point; undefined: as many as the number has (up to 10). */
  decimals?: number;
  /** Thousands separators (default on; scientific numbers have none). */
  grouping?: boolean;
  /** Currency style: an ISO 4217 code such as USD, EUR, PLN (default USD). */
  currency?: string;
};

export const MAX_DECIMALS = 10;
export const DEFAULT_CURRENCY = 'USD';
/** Offered in the currency box (any other ISO 4217 code can be typed). */
export const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'PLN', 'CHF', 'JPY', 'CNY', 'INR', 'CAD', 'AUD', 'SEK', 'NOK', 'CZK'];

const isStyle = (value: unknown): value is NumberStyle => NUMBER_STYLES.includes(value as NumberStyle);
const validDecimals = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_DECIMALS;

/** A format as stored (null when there is none, which removes it); only the settings that differ from the defaults. */
export function numberFormatText(format: NumberFormat | null): string | null {
  if (!format) return null;
  return JSON.stringify({
    style: format.style,
    ...(validDecimals(format.decimals) ? { decimals: format.decimals } : {}),
    ...(format.grouping === false && format.style !== 'scientific' ? { grouping: false } : {}),
    ...(format.style === 'currency' ? { currency: (format.currency || DEFAULT_CURRENCY).toUpperCase() } : {}),
  });
}

/** A stored format, read tolerantly: unknown settings are dropped; an unreadable one is logged and ignored. */
export function parseNumberFormat(text: string, columnId = ''): NumberFormat | undefined {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> | null;
    if (!parsed || !isStyle(parsed.style)) throw new Error('no known style');
    const currency = typeof parsed.currency === 'string' && isCurrencyCode(parsed.currency) ? parsed.currency.toUpperCase() : undefined;
    return {
      style: parsed.style,
      ...(validDecimals(parsed.decimals) ? { decimals: parsed.decimals } : {}),
      ...(parsed.grouping === false ? { grouping: false } : {}),
      ...(parsed.style === 'currency' ? { currency: currency ?? DEFAULT_CURRENCY } : {}),
    };
  } catch (error) {
    logger.warn({ error: String(error), columnId, text }, 'number format of a column: unreadable, numbers shown as they are');
    return undefined;
  }
}

/** The view's number formats, by column id. */
export function viewNumberFormats(options: ViewOptions | null | undefined): Map<string, NumberFormat> {
  return columnOptionsOf(options, 'column_formats', parseNumberFormat);
}

const NUMERIC_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** The number a cell holds: a finite number, or text that is one ("12.5", "-3", "1e6"); undefined otherwise. */
export function numericValue(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || !NUMERIC_TEXT.test(value.trim())) return undefined;
  const number = Number(value.trim());
  return Number.isFinite(number) ? number : undefined;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatterOf(format: NumberFormat): Intl.NumberFormat {
  const key = numberFormatText(format) ?? '';
  let formatter = formatters.get(key);
  if (!formatter) {
    const digits = validDecimals(format.decimals)
      ? { minimumFractionDigits: format.decimals, maximumFractionDigits: format.decimals }
      : { maximumFractionDigits: MAX_DECIMALS };
    formatter = new Intl.NumberFormat(undefined, {
      ...digits,
      style: format.style === 'scientific' || format.style === 'number' ? 'decimal' : format.style,
      notation: format.style === 'scientific' ? 'scientific' : 'standard',
      useGrouping: format.style !== 'scientific' && format.grouping !== false,
      ...(format.style === 'currency' ? { currency: format.currency || DEFAULT_CURRENCY } : {}),
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

/** A number as the format shows it. */
export function formatNumber(value: number, format: NumberFormat): string {
  return withSwissGrouping(formatterOf(format), value);
}

/** How a format shows numbers (for totals of a column's cells); undefined without a format. */
export function numberFormatter(format: NumberFormat | undefined): ((value: number) => string) | undefined {
  return format && ((value: number) => formatNumber(value, format));
}

/**
 * A cell's value as the format shows it; undefined when the cell holds no number, or text with more digits than a
 * number keeps (a 20-digit id): shown as it is, never with other digits.
 */
export function formattedNumber(value: unknown, format: NumberFormat | undefined): string | undefined {
  if (!format) return undefined;
  const number = numericValue(value);
  if (number === undefined || (typeof value === 'string' && !keepsAllDigits(value))) return undefined;
  return formatNumber(number, format);
}
