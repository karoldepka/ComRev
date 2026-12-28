import { describe, expect, it } from 'vitest';
import type { DataRow } from '../../types/table';
import type { Column } from './columns';
import { readImportRows, whyLeftOut } from './importRead';
import { cellTextReader } from './referenceText';
import { requiredCheck } from './requiredValues';

const amount: Column = { id: 'amount', label: 'Amount', types: ['numeric'], required: true };
const person: Column = { id: 'person', label: 'Person', types: ['reference'], refTableId: 'people', required: true };
const columns: Column[] = [{ id: 'full_name', label: 'Full Name' }, amount, person];
const lacking = requiredCheck(columns, () => true);

const read = (rows: string[][], targetIds: (string | null)[]) => readImportRows({
  rows, targetIds, tableId: 't', columnById: new Map(columns.map((column) => [column.id, column])),
  readCell: cellTextReader(() => [{ id: 'anna', full_name: 'Anna' }], () => false),
  lackingIn: (clipboard) => clipboard.nodes.map((node) => lacking(node)),
});
const valuesOf = (nodes: DataRow[] | undefined) => nodes?.map((node) => [node['full_name'], node['amount'], node['person']]);

describe('the rows of a file where some attributes are required', () => {
  it('are added when they have them, links by name', () => {
    const { clipboard, leftOut } = read([['Loan', '100', 'anna'], ['Rent', '', 'Anna'], ['Food', '5', 'Ana']], ['full_name', 'amount', 'person']);
    expect(valuesOf(clipboard?.nodes)).toEqual([['Loan', 100, 'anna']]);
    expect(clipboard?.rootIds).toEqual(clipboard?.nodes.map((node) => node['id']));
    expect(leftOut).toEqual([
      { cells: ['Rent', '', 'Anna'], missing: ['Amount'], unread: [] },
      { cells: ['Food', '5', 'Ana'], missing: ['Person'], unread: ['"Ana" in Person'] },
    ]);
  });

  it('are all left out when the file does not have them', () => {
    const { clipboard, leftOut } = read([['Loan', '100'], ['Rent', '20']], ['full_name', 'amount']);
    expect(clipboard).toBeNull();
    expect(leftOut).toHaveLength(2);
  });

  it('say why, each attribute once', () => {
    const { leftOut } = read([['Loan', '', ''], ['Food', '5', 'Ana']], ['full_name', 'amount', 'person']);
    expect(whyLeftOut(leftOut)).toBe('no Amount or Person, which is required here (could not read: "Ana" in Person)');
  });
});

describe('the cells of rows that are added', () => {
  it('stay empty where they could not be read', () => {
    const optional = columns.map((column) => ({ ...column, required: false }));
    const { clipboard, unread } = readImportRows({
      rows: [['Loan', 'a lot']], targetIds: ['full_name', 'amount'], tableId: 't', columnById: new Map(optional.map((column) => [column.id, column])),
      readCell: cellTextReader(() => [], () => false), lackingIn: (all) => all.nodes.map(() => []),
    });
    expect(valuesOf(clipboard?.nodes)).toEqual([['Loan', undefined, undefined]]);
    expect(unread).toEqual(['"a lot" in Amount']);
  });
});
