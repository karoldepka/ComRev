import { describe, expect, it } from 'vitest';
import {
  formatNumber, formattedNumber, isCurrencyCode, numberFormatText, numericValue, parseNumberFormat, viewNumberFormats,
  type NumberFormat,
} from './viewFormats';

/** What the viewer's locale would show, for comparing without depending on the machine's locale. */
const intl = (value: number, options: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(undefined, options).formatToParts(value)
    .map((part) => (part.type === 'group' ? "'" : part.value)).join('');

describe('the number a cell holds', () => {
  it('is a finite number or text that is one', () => {
    expect(numericValue(12.5)).toBe(12.5);
    expect(numericValue(' -3 ')).toBe(-3);
    expect(numericValue('1e6')).toBe(1_000_000);
    expect(numericValue('.5')).toBe(0.5);
  });

  it('is none for other values', () => {
    for (const value of ['', 'abc', '12 apples', '1,234', null, undefined, true, Number.NaN, Number.POSITIVE_INFINITY, '2026-12-20']) {
      expect(numericValue(value)).toBeUndefined();
    }
  });
});

describe('a number as a format shows it', () => {
  it('rounds to the set decimals, with thousands separators by default (also where the locale skips them under 10 000)', () => {
    expect(formatNumber(1234.5678, { style: 'number', decimals: 2 })).toBe(intl(1234.5678, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true }));
    expect(formatNumber(1234.5, { style: 'number', decimals: 0, grouping: false })).toBe(intl(1235, { maximumFractionDigits: 0, useGrouping: false }));
  });

  it('groups thousands the Swiss way, with an apostrophe, by default', () => {
    const decimal = new Intl.NumberFormat(undefined).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';
    expect(formatNumber(1234567.89, { style: 'number', decimals: 2 })).toBe(`1'234'567${decimal}89`);
    expect(formatNumber(1234567.89, { style: 'number', decimals: 2, grouping: false })).not.toContain("'");
  });

  it('keeps every decimal the number has when none are set', () => {
    expect(formatNumber(0.123456, { style: 'number' })).toBe(intl(0.123456, { maximumFractionDigits: 10, useGrouping: true }));
  });

  it('shows 0.25 as 25% in percent', () => {
    expect(formatNumber(0.25, { style: 'percent' })).toBe(intl(0.25, { style: 'percent', maximumFractionDigits: 10, useGrouping: true }));
  });

  it('shows a currency with its sign', () => {
    const shown = formatNumber(1234.5, { style: 'currency', currency: 'EUR', decimals: 2 });
    expect(shown).toBe(intl(1234.5, { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true }));
    expect(shown).toContain('€');
  });

  it('shows scientific numbers without separators', () => {
    expect(formatNumber(123456, { style: 'scientific', decimals: 2 }))
      .toBe(intl(123456, { notation: 'scientific', minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }));
  });

  it('leaves text with more digits than a number keeps as it is (an id is never shown with other digits)', () => {
    expect(formattedNumber('12345678901234567890', { style: 'number' })).toBeUndefined();
    expect(formattedNumber('12345678.25', { style: 'number', decimals: 2, grouping: false })).toBe(formatNumber(12345678.25, { style: 'number', decimals: 2, grouping: false }));
  });

  it('leaves cells that hold no number as they are', () => {
    expect(formattedNumber('abc', { style: 'percent' })).toBeUndefined();
    expect(formattedNumber(5, undefined)).toBeUndefined();
    expect(formattedNumber('0.5', { style: 'percent' })).toBe(formatNumber(0.5, { style: 'percent' }));
  });
});

describe('formats as a view keeps them', () => {
  it('are stored with only what differs from the defaults, and read back the same', () => {
    const formats: NumberFormat[] = [
      { style: 'number', decimals: 2, grouping: false },
      { style: 'percent' },
      { style: 'currency', currency: 'PLN', decimals: 0 },
      { style: 'scientific', decimals: 3 },
    ];
    for (const format of formats) expect(parseNumberFormat(numberFormatText(format) ?? '')).toEqual(format);
    expect(numberFormatText({ style: 'number', grouping: true })).toBe('{"style":"number"}');
    expect(numberFormatText({ style: 'currency' })).toBe('{"style":"currency","currency":"USD"}');
    expect(numberFormatText({ style: 'scientific', grouping: false })).toBe('{"style":"scientific"}');
    expect(numberFormatText(null)).toBeNull();
  });

  it('drop settings that cannot be used instead of failing', () => {
    expect(parseNumberFormat('{"style":"number","decimals":99}')).toEqual({ style: 'number' });
    expect(parseNumberFormat('{"style":"currency","currency":"XYZW"}')).toEqual({ style: 'currency', currency: 'USD' });
    expect(parseNumberFormat('{"style":"roman"}')).toBeUndefined();
    expect(parseNumberFormat('{broken')).toBeUndefined();
    expect([...viewNumberFormats({ column_formats: { a: '{"style":"percent"}', b: '{broken' } }).keys()]).toEqual(['a']);
  });

  it('take only currencies the browser knows', () => {
    expect(isCurrencyCode('EUR')).toBe(true);
    expect(isCurrencyCode('pln')).toBe(true);
    expect(isCurrencyCode('EU')).toBe(false);
    expect(isCurrencyCode('ABC')).toBe(false);
    expect(isCurrencyCode('')).toBe(false);
  });
});
