import { describe, expect, it } from 'vitest';
import type { Column } from './columns';
import { cellTextReader } from './referenceText';

const people = [{ id: 'a', full_name: 'Anna Nowak' }, { id: 'b', full_name: 'Bartek' }, { id: 'c1', full_name: 'Jan' }, { id: 'c2', full_name: 'jan' }];
const person: Column & { refTableId: string } = { id: 'person', label: 'Person', types: ['reference'], refTableId: 'people' };
const team = { ...person, id: 'team', types: ['reference', 'array'] };
const read = cellTextReader(() => people, (column) => column.id === 'team');

describe('a link to a node, read from text', () => {
  it('is the node of that name, any case and spacing', () => {
    expect(read(person, ' anna  nowak ')).toEqual({ ok: true, value: 'a' });
    expect(read(person, '')).toEqual({ ok: true, value: null });
  });

  it('is a list where the cell holds several', () => {
    expect(read(team, 'Bartek')).toEqual({ ok: true, value: ['b'] });
    expect(read(team, 'Bartek, Anna Nowak; bartek')).toEqual({ ok: true, value: ['b', 'a'] });
  });

  it('is not guessed: nobody, or several of that name', () => {
    expect(read(person, 'Ana')).toEqual({ ok: false, reason: 'no node is called "Ana"', unknownNames: ['Ana'] });
    expect(read(person, 'Jan')).toEqual({ ok: false, reason: '2 nodes are called "Jan"' });
    expect(read(team, 'Bartek, Ana; Ola')).toEqual({ ok: false, reason: 'no node is called "Ana"', unknownNames: ['Ana', 'Ola'] });
    expect(read(team, 'Ana, Jan')).toEqual({ ok: false, reason: '2 nodes are called "Jan"' });
  });

  it('other columns read text as when typed', () => {
    expect(read({ id: 'stars', label: 'Stars', types: ['numeric'] }, '12')).toEqual({ ok: true, value: 12 });
  });
});
