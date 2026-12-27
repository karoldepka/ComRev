import { describe, expect, it } from 'vitest';
import { searchList } from '../utils/listSearch';
import { actionNamed } from './actionKeywords';

const MENU = ['Copy', 'Add comment', 'Add child', 'Move into…', 'Delete', 'Hide column'];
const found = (query: string) => searchList(MENU, query, (name) => actionNamed(name));

describe('an action', () => {
  it('is found by the beginnings of its words and of other words for it', () => {
    expect(found('co').items).toEqual(['Copy', 'Add comment', 'Hide column']);
    expect(found('mo in').items).toEqual(['Move into…']);
    expect(found('add sub-item').items).toEqual(['Add child']);
    expect(found('remove').items).toEqual(['Delete', 'Hide column']);
  });
  it('is found by a mistyped word, of its name or another word for it', () => {
    expect(found('delte')).toEqual({ items: ['Delete'], closest: true });
    expect(found('duplciate')).toEqual({ items: ['Copy'], closest: true });
    expect(found('comemnt')).toEqual({ items: ['Add comment'], closest: true });
  });
});
