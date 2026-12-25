import { describe, expect, it } from 'vitest';
import { filterRowsLocally, pageRowsLocally, sortLevelsOf } from './localRowQuery';

const rows = [
  { id: 'a', team: 'red', points: 3, name: 'Ann' },
  { id: 'b', team: 'blue', points: 5, name: 'Bob' },
  { id: 'c', team: 'red', points: 5, name: 'Cid' },
  { id: 'd', team: null, points: 1, name: 'Dee' },
  { id: 'e', team: 'blue', points: null, name: 'Eve' },
];
const idsSortedBy = (sort: string) => pageRowsLocally(rows, new URLSearchParams({ sort })).data.map((row) => row['id']);

describe('sort levels', () => {
  it('are read from the sort param, first first', () => {
    expect(sortLevelsOf('team:asc,points:desc:numeric')).toEqual([{ col: 'team', dir: 1 }, { col: 'points', dir: -1 }]);
    expect(sortLevelsOf(null)).toEqual([{ col: 'position', dir: 1 }]);
    expect(sortLevelsOf(' , ')).toEqual([{ col: 'position', dir: 1 }]);
  });
});

describe('rows sorted on this device as the server sorts them', () => {
  it('sort by one column, empty values last both ways', () => {
    expect(idsSortedBy('points:asc')).toEqual(['d', 'a', 'b', 'c', 'e']);
    expect(idsSortedBy('points:desc')).toEqual(['b', 'c', 'a', 'd', 'e']);
  });

  it('break ties by the next level', () => {
    expect(idsSortedBy('team:asc,points:desc')).toEqual(['b', 'e', 'c', 'a', 'd']);
    expect(idsSortedBy('team:desc,name:desc')).toEqual(['c', 'a', 'e', 'b', 'd']);
  });

  it('keep the loaded order of rows equal on every level', () => {
    expect(idsSortedBy('team:asc')).toEqual(['b', 'e', 'a', 'c', 'd']);
  });

  it('give the page asked for', () => {
    const page = pageRowsLocally(rows, new URLSearchParams({ sort: 'name:asc', page: '2', per_page: '2' }));
    expect(page.data.map((row) => row['id'])).toEqual(['c', 'd']);
    expect(page.total).toBe(5);
  });
});

/** The same rows and the same answers as the server's (backend_rs/src/store/tests_filters.rs). */
describe('rows filtered on this device as the server filters them', () => {
  const columns = [
    { id: 'done', types: ['boolean'] }, { id: 'about', types: ['text'] }, { id: 'tags', types: ['array'] }, { id: 'person', types: ['reference'] },
    { id: 'stars_diff__7d', types: ['numeric'], source_path: ['stars_diff', '7d'] },
  ];
  const table = [
    {
      id: 'yes', full_name: 'One <b>big</b> thing', done: true, done__value_note: 'the <b>do</b>cs say so &amp; more',
      about: 'a <i>quiet</i> place', tags: ['red', '100% wool'], person: 'anna', stars_diff: { '7d': 12 },
    },
    {
      id: 'no', full_name: 'Two', done: false, done__value_note: 'asked in March, not yet',
      about: 'plain a_b text', tags: [], person: ['anna', 'bartek'], stars_diff: { '7d': 3 },
    },
    { id: 'not_set', full_name: 'Three', about: '', person: null, tags: ['blue'] },
    { id: 'note_only', full_name: 'Four', done: null, done__value_note: 'ask the docs team', about: ' ' },
  ];
  const kept = (params: Record<string, string>) => filterRowsLocally(table, new URLSearchParams(params), columns)?.map((row) => row.id).sort();

  it('tell a yes/no cell nobody answered from a no', () => {
    expect(kept({ done: 'true' })).toEqual(['yes']);
    expect(kept({ done: 'false' })).toEqual(['no']);
    expect(kept({ done: '__empty__' })).toEqual(['not_set', 'note_only']);
    expect(kept({ done: 'true,__empty__' })).toEqual(['not_set', 'note_only', 'yes']);
  });

  it('find the notes on values by the words people read', () => {
    expect(kept({ done__value_note_like: 'docs' })).toEqual(['note_only', 'yes']);
    expect(kept({ done__value_note_like: 'SO & MORE' })).toEqual(['yes']);
    expect(kept({ done__value_note_like: '<b>' })).toEqual([]);
    expect(kept({ done__value_note_like: 'docs', done: 'true' })).toEqual(['yes']);
    expect(kept({ done__value_note_like: 'march, team' })).toEqual(['no', 'note_only']);
    expect(kept({ done__value_note: '__empty__' })).toEqual(['not_set']);
    expect(kept({ q: 'docs' })).toEqual(['note_only', 'yes']);
  });

  it('find texts by their words, whatever they are formatted with', () => {
    expect(kept({ about_like: 'a quiet place' })).toEqual(['yes']);
    expect(kept({ about_like: 'a_b' })).toEqual(['no']);
    expect(kept({ about: '__empty__' })).toEqual(['not_set', 'note_only']);
    expect(kept({ full_name_like: 'big thing' })).toEqual(['yes']);
    expect(kept({ q: 'big thing' })).toEqual(['yes']);
    expect(kept({ q: '%' })).toEqual([]);
  });

  it('read lists, references and columns kept deeper', () => {
    expect(kept({ person: 'anna' })).toEqual(['no', 'yes']);
    expect(kept({ person: 'bartek,__empty__' })).toEqual(['no', 'not_set', 'note_only']);
    expect(kept({ tags: '__empty__' })).toEqual(['no', 'note_only']);
    expect(kept({ tags_like: '100%' })).toEqual(['yes']);
    expect(kept({ stars_diff__7d_min: '10' })).toEqual(['yes']);
  });

  it('leave it to the server where a filter can not be checked here', () => {
    expect(kept({ when_created_after: '2000-01-01T00:00:00Z' })).toBeUndefined();
  });
});
