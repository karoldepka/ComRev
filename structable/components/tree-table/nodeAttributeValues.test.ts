import { describe, expect, it } from 'vitest';
import { nodeAttributeValues } from './nodeAttributeValues';
import { FULL_NAME_COL_ID, type Column } from './columns';
import { rowVal } from '../../utils/rowVal';

const columns: Column[] = [
  { id: FULL_NAME_COL_ID, label: 'Full Name', types: ['text'] },
  { id: 'amount', label: 'Amount', types: ['numeric'] },
  { id: 'note', label: 'Note', types: ['text'] },
  { id: 'team', label: 'Team', types: ['array'] },
  { id: 'other', label: 'Other class only', types: ['text'] },
  { id: 'when_created', label: 'When created', types: ['timestamptz'] },
  { id: 'group', label: 'Group', isGroup: true },
];
const row = { id: 'n1', full_name: 'Lunch', amount: 12.5, note: ' ', team: ['p1', 'p2'], other: 'x', when_created: '2026-12-21T12:00:00Z' };

describe('nodeAttributeValues', () => {
  it('lists the node\'s filled attributes in words and names the empty ones', () => {
    const shown = nodeAttributeValues(columns, row, {
      hasAttribute: (_row, columnId) => columnId !== 'other',
      valueOf: (candidate, column) => rowVal(candidate, column.id),
      nameOfNode: (id) => ({ p1: 'Anna', p2: 'Bartek' } as Record<string, string>)[id],
    });
    expect(shown.filled).toEqual([
      { columnId: 'amount', label: 'Amount', text: '12.5' },
      { columnId: 'team', label: 'Team', text: 'Anna, Bartek' },
    ]);
    expect(shown.empty).toEqual(['Note']);
  });
});
