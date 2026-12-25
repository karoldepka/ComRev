import { describe, expect, it } from 'vitest';
import { columnFilterParams, EMPTY_VALUE, filterWords, hasColumnFilter, valuesWords, withChoiceSwitched, withFilter, YES_NO_CHOICES, yesNoWords } from './columnFilters';

const done = { id: 'done', filterType: 'boolean' } as const;
const switched = (filter: string | undefined, choice: string) => withChoiceSwitched(filter, choice, YES_NO_CHOICES);

describe('the filters of a column', () => {
  it('are one on its values and one on the notes on them', () => {
    expect(columnFilterParams(done)).toEqual(['done', 'done__value_note_like']);
    expect(columnFilterParams({ id: 'about', filterType: 'text' })).toEqual(['about_like', 'about__value_note_like']);
    expect(columnFilterParams({ id: 'when' })).toEqual(['when__value_note_like']);
  });

  it('are in force when either is', () => {
    expect(hasColumnFilter(done, {})).toBe(false);
    expect(hasColumnFilter(done, { done: 'true' })).toBe(true);
    expect(hasColumnFilter(done, { done__value_note_like: 'docs' })).toBe(true);
    expect(hasColumnFilter(done, { other: 'true', done_like: 'x' })).toBe(false);
  });

  it('are set and removed one by one', () => {
    expect(withFilter({ q: 'a' }, 'done', 'true')).toEqual({ q: 'a', done: 'true' });
    expect(withFilter({ q: 'a', done: 'true' }, 'done', null)).toEqual({ q: 'a' });
  });

  it('keep their places when one of them changes', () => {
    expect(Object.keys(withFilter({ done: 'true', q: 'a' }, 'done', 'false'))).toEqual(['done', 'q']);
  });

  it('stay the same object when nothing changes', () => {
    const filters = { done: 'true' };
    expect(withFilter(filters, 'done', 'true')).toBe(filters);
    expect(withFilter(filters, 'q', null)).toBe(filters);
  });
});

describe('a yes/no filter', () => {
  it('adds and takes away answers, always in the same order', () => {
    expect(switched(undefined, 'false')).toBe('false');
    expect(switched('false', 'true')).toBe('true,false');
    expect(switched('true,false', 'false')).toBe('true');
  });

  it('is none without an answer chosen, and with all chosen: every row is kept', () => {
    expect(switched('true', 'true')).toBeNull();
    expect(switched('true,false', EMPTY_VALUE)).toBeNull();
  });

  it('drops values that are no answers (from an address typed by hand)', () => {
    expect(switched('maybe', 'true')).toBe('true');
  });
});

describe('filters in words', () => {
  const words = (key: string, value: string) =>
    filterWords(key, value, (id) => (id === 'done' ? 'Processes persist' : id), (_, values) => yesNoWords(values));

  it('name the column and what is kept', () => {
    expect(words('done', 'true')).toBe('Processes persist = yes');
    expect(words('done', `true,${EMPTY_VALUE}`)).toBe('Processes persist = yes or not set');
    expect(words('stars_min', '5')).toBe('stars ≥ 5');
    expect(words('stars_max', '5')).toBe('stars ≤ 5');
    expect(words('about_like', 'quiet')).toBe('about contains “quiet”');
    expect(words('about_like', 'quiet, still')).toBe('about contains “quiet” or “still”');
    expect(words('q', 'quiet')).toBe('Contains “quiet”');
  });

  it('say when it is the notes on the values that are filtered', () => {
    expect(words('done__value_note_like', 'docs')).toBe('Note on Processes persist contains “docs”');
  });

  it('never show a made-up value as it is written', () => {
    expect(valuesWords(`id_1,${EMPTY_VALUE}`, () => 'Anna')).toBe('Anna or empty');
  });
});
