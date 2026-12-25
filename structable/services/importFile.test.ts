import { describe, expect, it } from 'vitest';
import {
  csvDelimiterOf, guessTargets, importFormatOf, importRows, isNumberColumnOf, outlineFileClipboard, rowsClipboard,
} from './importFile';

const columns = [
  { id: 'full_name', label: 'Full Name' },
  { id: 'stars', label: 'Stars' },
  { id: 'when_happened', label: 'When Really Happened' },
];

describe('the format of a file', () => {
  it('goes by the extension', () => {
    expect(importFormatOf('data.CSV', 'a;b')).toBe('csv');
    expect(importFormatOf('data.tsv', 'a,b')).toBe('tsv');
    expect(importFormatOf('notes.opml', '<opml>')).toBe('outline');
    expect(importFormatOf('list.md', '- a')).toBe('outline');
  });

  it('else by the first line', () => {
    expect(importFormatOf('data.txt', 'a\tb\n1\t2')).toBe('tsv');
    expect(importFormatOf('list.txt', '- a\n  - b')).toBe('outline');
  });
});

describe('the rows of a CSV or TSV file', () => {
  it('reads quoted cells with commas, quotes and line breaks', () => {
    expect(importRows('name,note\n"Smith, Ann","said ""hi""\nthen left"\n', 'csv')).toEqual([
      ['name', 'note'], ['Smith, Ann', 'said "hi"\nthen left'],
    ]);
  });

  it('reads semicolons where they separate the cells', () => {
    expect(csvDelimiterOf('name;price\nA;1,5')).toBe(';');
    expect(csvDelimiterOf('"a;b",c\n')).toBe(',');
    expect(importRows('name;price\nA;1,5\n', 'csv')).toEqual([['name', 'price'], ['A', '1,5']]);
  });

  it('skips blank lines and a byte order mark, and evens out short rows', () => {
    expect(importRows('﻿a\tb\tc\n\n1\t2\n', 'tsv')).toEqual([['a', 'b', 'c'], ['1', '2', '']]);
  });
});

describe('where each file column goes at first', () => {
  it('into the table\'s column of the same name or id, any case', () => {
    expect(guessTargets(['full name', 'STARS', 'when_happened'], columns)).toEqual([
      { kind: 'column', columnId: 'full_name' }, { kind: 'column', columnId: 'stars' }, { kind: 'column', columnId: 'when_happened' },
    ]);
  });

  it('a "Name" or "Title" header into the name; other new ones into new columns', () => {
    expect(guessTargets(['Price', 'Title'], columns)).toEqual([{ kind: 'new' }, { kind: 'column', columnId: 'full_name' }]);
  });

  it('the first column into the name when no header is one', () => {
    expect(guessTargets(['Repo', 'Stars'], columns)).toEqual([{ kind: 'column', columnId: 'full_name' }, { kind: 'column', columnId: 'stars' }]);
  });

  it('each table column once, and nothing from a header-less column', () => {
    expect(guessTargets(['Stars', 'stars', ''], columns)).toEqual([{ kind: 'column', columnId: 'stars' }, { kind: 'new' }, { kind: 'skip' }]);
  });
});

describe('file rows as nodes', () => {
  it('put each cell into its column, read as typed there; empty cells and skipped columns left out', () => {
    const clipboard = rowsClipboard([['Ann', '3', 'x'], ['Bob', '', 'y']], ['full_name', 'stars', null], 'people',
      (columnId, text) => (columnId === 'stars' ? Number(text) : text));
    expect(clipboard?.nodes).toEqual([
      { id: 'imported0', parent_child: [], full_name: 'Ann', stars: 3 },
      { id: 'imported1', parent_child: [], full_name: 'Bob' },
    ]);
    expect(clipboard?.rootIds).toEqual(['imported0', 'imported1']);
    expect(clipboard?.mode).toBe('copy');
  });

  it('leave out values that cannot be read', () => {
    const clipboard = rowsClipboard([['Ann', 'abc']], ['full_name', 'stars'], 'people', (columnId, text) => (columnId === 'stars' ? undefined : text));
    expect(clipboard?.nodes[0]).toEqual({ id: 'imported0', parent_child: [], full_name: 'Ann' });
  });

  it('none from no rows', () => {
    expect(rowsClipboard([], ['full_name'], 'people', (_, text) => text)).toBeNull();
  });
});

describe('number columns', () => {
  it('are columns whose filled cells are all numbers, written either way', () => {
    expect(isNumberColumnOf(['1', '', '2.5', '1 234,5', '25%'])).toBe(true);
    expect(isNumberColumnOf(['1', 'two'])).toBe(false);
    expect(isNumberColumnOf(['', ' '])).toBe(false);
  });
});

describe('an outline file', () => {
  it('becomes nested nodes', () => {
    const clipboard = outlineFileClipboard('﻿- Plan\n  - Buy\n- Done', 'notes');
    expect(clipboard?.rootIds).toHaveLength(2);
    expect(clipboard?.nodes.map((node) => node['full_name'])).toEqual(['Plan', 'Buy', 'Done']);
  });
});
