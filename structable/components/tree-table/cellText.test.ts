import { describe, expect, it } from 'vitest';
import { cellCopyText } from './cellText';
import { CLASSES_COLUMN, type Column } from './columns';

const nameOf = (id: string) => ({ p1: 'Anna', p2: 'Bartek' } as Record<string, string>)[id];
const team: Column = { id: 'team', label: 'Team', types: ['reference', 'array'], refTableId: 'people' };
const lead: Column = { id: 'lead', label: 'Lead', types: ['reference'], refTableId: 'people' };
const words: Column = { id: 'tags', label: 'Tags', types: ['array'] };

describe('cellCopyText', () => {
  it('names the linked nodes a reference attribute points to', () => {
    expect(cellCopyText(['p1', 'p2'], nameOf, team)).toBe('Anna, Bartek');
    expect(cellCopyText('p1', nameOf, lead)).toBe('Anna');
  });

  it('shows a linked node it cannot name as Private item, never its id', () => {
    expect(cellCopyText(['p1', 'secret-project'], nameOf, team)).toBe('Anna, Private item');
    expect(cellCopyText('secret-project', nameOf, lead)).toBe('Private item');
    expect(cellCopyText(['person'], nameOf, CLASSES_COLUMN)).toBe('Private item');
  });

  it('keeps a plain list of words as words', () => {
    expect(cellCopyText(['red', 'blue'], nameOf, words)).toBe('red, blue');
    expect(cellCopyText(['red', 'blue'], nameOf)).toBe('red, blue');
  });

  it('still writes yes and no as a spreadsheet does', () => {
    expect(cellCopyText(true, nameOf)).toBe('TRUE');
    expect(cellCopyText(null, nameOf, team)).toBe('');
    expect(cellCopyText('', nameOf, lead)).toBe('');
  });
});
