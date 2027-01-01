import { describe, expect, it } from 'vitest';
import { describeEdit, type HistoryEntry } from './history';
import { nodeMention } from './nodeMentions';

const words = (op: string, payload: Record<string, unknown>) =>
  describeEdit({ id: 'op1', op, when: '2026-12-25T00:00:00Z', node_ids: [], payload } as unknown as HistoryEntry, {}, (id) => (id === 'stars' ? 'Stars' : id));
const plan = nodeMention('plan');
const setting = (col_id: string, value: unknown) => words('row.patch', { table_id: 'tables', row_id: 'plan', col_id, value });

describe('an edit in words', () => {
  it('names what a view keeps for a column', () => {
    expect(setting('column_frozen__stars', true)).toBe(`Froze the column Stars of ${plan}`);
    expect(setting('column_frozen__stars', false)).toBe(`Unfroze the column Stars of ${plan}`);
    expect(setting('column_color__stars', '{}')).toBe(`Set the colors of the column Stars of ${plan}`);
    expect(setting('column_format__stars', null)).toBe(`Removed the number format of the column Stars of ${plan}`);
  });

  it('says when a table got a Google Sheet, and when it lost it', () => {
    expect(setting('google_sheet', { spreadsheet_id: 'x' })).toBe(`Linked ${plan} to a Google Sheet`);
    expect(setting('google_sheet', null)).toBe(`Unlinked ${plan} from its Google Sheet`);
  });

  it('says what something was made under', () => {
    expect(words('row.create', { table_id: 'tasks', row_id: 'a', title: 'Milk' })).toBe('Created “Milk”');
    expect(words('row.create', { table_id: 'tasks', row_id: 'a', title: 'Milk', parent_id: 'plan' })).toBe(`Created “Milk” under ${plan}`);
  });

  it('keeps the usual words for other cells', () => {
    expect(words('row.patch', { table_id: 'tasks', row_id: 'plan', col_id: 'stars', value: 5 })).toBe(`Set Stars of ${plan} to “5”`);
    expect(words('row.patch', { table_id: 'tables', row_id: 'plan', col_id: 'full_name', value: 'Plan' })).toBe(`Renamed ${plan} to “Plan”`);
  });
});
