import { describe, expect, it } from 'vitest';
import type { DataRow } from '../../types/table';
import type { Column } from './columns';
import { linkedFrom, missingInWords, missingNodes, readImportRows, whyLeftOut } from './importRead';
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

describe('nodes that the file names and nobody has', () => {
  const team: Column = { id: 'team', label: 'Team', types: ['reference', 'array'], refTableId: 'people' };
  const boss: Column = { id: 'boss', label: 'Boss', types: ['reference'], refTableId: 'bosses' };
  const people = [{ id: 'anna', full_name: 'Anna' }, { id: 'jan1', full_name: 'Jan' }, { id: 'jan2', full_name: 'Jan' }];
  const file = {
    rows: [['Loan', '100', 'Ana', 'anna, Ola', 'Max'], ['Rent', '', 'Zed', '', ''], ['Food', '5', ' ana ', 'Jan', '']],
    targetIds: ['full_name', 'amount', 'person', 'team', 'boss'],
    columnById: new Map([...columns, team, boss].map((column) => [column.id, column])),
    readCell: cellTextReader(() => people, (column) => column.id === 'team'),
  };
  let made = 0;
  const human = { classId: 'human', classLabel: 'Human', tableId: 'people' };
  const missing = missingNodes(file, (column) => (column.id === 'boss' ? null : human), () => `new${made += 1}`);

  it('are found once each, not where several have the name or none can be made', () => {
    expect(missing.map(({ id, name }) => `${id} ${name}`)).toEqual(['new1 Ana', 'new2 Zed', 'new3 Ola']);
    expect(missingInWords(missing)).toBe('“Ana”, “Zed”, “Ola” (Human)');
  });

  it('are made for the rows that are added, which link to them', () => {
    const withThem = readImportRows({
      ...file, tableId: 't', lackingIn: (clipboard) => clipboard.nodes.map((node) => lacking(node)),
      readCell: cellTextReader(() => [...people, ...missing.map(({ id, name }) => ({ id, full_name: name }))], (column) => column.id === 'team'),
    });
    expect(withThem.clipboard?.nodes.map((node) => [node['full_name'], node['person'], node['team']])).toEqual([['Loan', 'new1', ['anna', 'new3']], ['Food', 'new1', undefined]]);
    expect(linkedFrom(withThem.clipboard, missing).map(({ name }) => name)).toEqual(['Ana', 'Ola']);
    expect(linkedFrom(null, missing)).toEqual([]);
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
