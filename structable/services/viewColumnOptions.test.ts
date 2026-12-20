import { describe, expect, it } from 'vitest';
import type { ViewOptions } from '../types/table';
import { columnOptionField, columnOptionsOf, parseColumnOptionField, withColumnOption } from './viewColumnOptions';

const NO_OPTIONS: ViewOptions = {};

describe('a view\'s settings per column', () => {
  it('travel as one field per column and setting', () => {
    expect(columnOptionField('column_colors', 'status')).toBe('column_color__status');
    expect(columnOptionField('column_formats', 'price')).toBe('column_format__price');
    expect(parseColumnOptionField('column_color__stars_diff__7d')).toEqual({ key: 'column_colors', columnId: 'stars_diff__7d' });
    expect(parseColumnOptionField('column_format__price')).toEqual({ key: 'column_formats', columnId: 'price' });
  });

  it('are not read from other fields', () => {
    expect(parseColumnOptionField('column_color__')).toBeUndefined();
    expect(parseColumnOptionField('column_validation__status')).toBeUndefined();
    expect(parseColumnOptionField('full_name')).toBeUndefined();
  });

  it('are set and removed one column at a time, other settings kept', () => {
    const both = withColumnOption(withColumnOption(NO_OPTIONS, 'column_formats', 'a', '{"style":"percent"}'), 'column_colors', 'a', '[]');
    expect(both.column_formats).toEqual({ a: '{"style":"percent"}' });
    const removed = withColumnOption(both, 'column_formats', 'a', null);
    expect(removed.column_formats).toEqual({});
    expect(removed.column_colors).toEqual({ a: '[]' });
    expect(withColumnOption(both, 'column_formats', 'a', '  ').column_formats).toEqual({});
  });

  it('are read per column, leaving out what reads as nothing', () => {
    const options: ViewOptions = { column_formats: { a: '1', b: 'x' } };
    const read = columnOptionsOf(options, 'column_formats', (text) => (text === 'x' ? undefined : Number(text)));
    expect([...read]).toEqual([['a', 1]]);
    expect(columnOptionsOf(undefined, 'column_formats', (text) => text).size).toBe(0);
  });
});
