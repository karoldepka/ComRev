import { describe, expect, it } from 'vitest';
import { tablesUnder } from './useWhatIsShown';
import type { DataRow } from '../../types/table';

const table = (id: string, children: string[] = []): DataRow => ({ id, full_name: id, parent_child: children }) as DataRow;

describe('what a table going public shows', () => {
  it('names the tables under it, each once, also in circles', () => {
    const tables = [table('plan', ['tasks', 'notes']), table('tasks', ['plan', 'deep']), table('notes'), table('deep'), table('other')];
    expect(tablesUnder(tables, 'plan').map((each) => each.id)).toEqual(['tasks', 'notes', 'deep']);
    expect(tablesUnder(tables, 'other')).toEqual([]);
  });
});
