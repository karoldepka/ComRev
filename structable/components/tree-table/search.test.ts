import { describe, expect, it } from 'vitest';
import type { DataRow } from '../../types/table';
import type { Column, TreeRow } from './columns';
import { buildGlobalSearchResults, closestGlobalSearchResults, type GlobalSearchInput, type SearchScope } from './search';

const column = (id: string, label: string) => ({ id, label }) as Column;
const row = (id: string, full_name: string): DataRow => ({ id, full_name });
const COLUMNS = [column('full_name', 'Full Name'), column('money_amount', 'Money amount'), column('notes', 'Notes')];
const HERE = [row('receipt', 'Receipt of May'), row('plan', 'Plan')];

const input = (typed: string, scope: SearchScope = 'all'): GlobalSearchInput => ({
  needle: typed.toLowerCase(), scope, tableId: 'here', tableTitle: 'Here',
  allLeafColumns: COLUMNS, visibleLeafColumns: COLUMNS, hiddenColumnIds: new Set(['notes']),
  treeRows: HERE.map((each) => ({ row: each, rowId: String(each.id) }) as TreeRow), loadedRows: HERE, serverRows: [],
  allTables: [{ tableId: 'other', tableTitle: 'Other', columns: [column('amount', 'Amount')], rows: [] }],
  cellSearchValue: (each, col) => each[col.id],
});
const OTHERS = [{ tableId: 'here', tableTitle: 'Here', rows: [row('receipt', 'Receipt of May'), row('received', 'Received goods')] }];
const ids = (typed: string, scope?: SearchScope, others = OTHERS) => {
  const { results, closest } = closestGlobalSearchResults(input(typed, scope), others);
  return { ids: results.map(({ id }) => id), closest };
};

describe('a search that nothing fits', () => {
  it('finds the columns and the displayed rows of the closest names', () => {
    expect(buildGlobalSearchResults(input('mony amuont'))).toEqual([]);
    expect(ids('mony amuont')).toEqual({ ids: ['column:money_amount'], closest: true });
    expect(ids('reciept')).toEqual({ ids: ['displayed:receipt:full_name'], closest: true });
  });
  it('finds rows that are not displayed too, to be opened (no filter for the mistyped word would show them)', () => {
    const { results } = closestGlobalSearchResults(input('recieved'), OTHERS);
    expect(results).toMatchObject([{ kind: 'all-row', rowId: 'received', opensNode: true, title: 'Received goods' }]);
  });
  it('looks only where it was told to', () => {
    expect(ids('reciept', 'columns').ids).toEqual([]);
    expect(ids('mony', 'row-names').ids).toEqual([]);
    expect(ids('amonut', 'all-tables').ids).toEqual(['column:other:amount']);
  });
  it('finds the words of a name in any order, which is no mistake', () => {
    expect(ids('may receipt')).toEqual({ ids: ['displayed:receipt:full_name'], closest: false });
  });
  it('finds no node without a name', () => {
    expect(ids('untitlde', 'row-names', [{ tableId: 'here', tableTitle: 'Here', rows: [{ id: 'nameless' }] }]).ids).toEqual([]);
  });
});
