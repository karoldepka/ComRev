import { describe, expect, it } from 'vitest';
import { columnSettingValue, withColumnSetting, type ApiCustomColumn } from '../../types/table';
import { describeFailures, ruleFailures } from '../../services/validation';
import { columnPropertyChanges } from './columnProperties';
import { requiredRule } from './useCellRules';
import type { Column } from './columns';
import { missingRequired, whyNotCopied, whyNotEmptied } from './requiredValues';

const stored: ApiCustomColumn = {
  id: 'person', title: 'Person', description: null, expression: null, position_before: null, position_after: null,
  types: ['reference'], data_types: ['text'], ref_class_ids: [],
};

describe('a required attribute', () => {
  it('is stored as true or false', () => {
    expect(columnSettingValue('required', true)).toBe(true);
    expect(columnSettingValue('required', 'yes')).toBe(false);
    expect(withColumnSetting(stored, 'required', true).required).toBe(true);
  });

  it('is one change of the column when it changes, none when it stays', () => {
    expect(columnPropertyChanges(stored, { source_path: null, required: true })).toEqual([['required', true]]);
    expect(columnPropertyChanges({ ...stored, required: true }, { source_path: null, required: true })).toEqual([]);
    expect(columnPropertyChanges({ ...stored, required: true }, { source_path: null, required: false })).toEqual([['required', false]]);
    expect(columnPropertyChanges(stored, { source_path: null })).toEqual([]);
  });

  it('marks an empty cell with a message naming the attribute, and lets a filled one pass', () => {
    const column: Column = { id: 'person', label: 'Person', types: ['reference'], required: true };
    const rule = [{ scope: 'attribute' as const, rule: requiredRule(column) }];
    expect(describeFailures(ruleFailures(rule, '', {}))).toBe('Person is required: give it a value');
    expect(ruleFailures(rule, [], {})).toHaveLength(1);
    expect(ruleFailures(rule, 'p1', {})).toEqual([]);
  });
});

describe('a node with required attributes', () => {
  const person: Column = { id: 'person', label: 'Person', types: ['reference'], required: true };
  const amount: Column = { id: 'money_amount', label: 'money amount', types: ['numeric'], required: true };
  const note: Column = { id: 'note', label: 'Note', types: ['text'] };
  const columns = [person, amount, note];
  const always = () => true;
  const loan = { id: 'loan', full_name: 'Loan', person: 'ada', money_amount: 0, note: 'x' };

  it('lacks those without a value: 0 is one, blank text and an empty list are not', () => {
    expect(missingRequired(columns, loan, always)).toEqual([]);
    expect(missingRequired(columns, { id: 'a', person: [], money_amount: ' ' }, always)).toEqual([person, amount]);
    expect(missingRequired(columns, { id: 'a' }, (_row, columnId) => columnId === 'person')).toEqual([person]);
  });

  it('may have a required value changed, not taken away', () => {
    const whyNot = (column: Column, value: unknown) => whyNotEmptied(column, loan, { ...loan, [column.id]: value }, always);
    expect(whyNot(amount, null)).toMatch(/^money amount is required/);
    expect(whyNot(person, [])).toMatch(/^Person is required/);
    expect([whyNot(amount, 12), whyNot(amount, 0), whyNot(note, null)]).toEqual([null, null, null]);
  });

  it('whose value was missing before is not held up, nor one without the attribute', () => {
    expect(whyNotEmptied(amount, { id: 'old' }, { id: 'old', money_amount: null }, always)).toBeNull();
    expect(whyNotEmptied(amount, loan, { ...loan, money_amount: null }, () => false)).toBeNull();
    expect(whyNotEmptied(undefined, loan, loan, always)).toBeNull();
  });

  it('is not copied without them, and the message names it and what it lacks', () => {
    const titleOf = (row: { full_name?: unknown }) => String(row.full_name);
    expect(whyNotCopied(columns, [loan], always, titleOf)).toBeNull();
    expect(whyNotCopied(columns, [loan, { id: 'b', full_name: 'Waffles', person: 'ada' }], always, titleOf)).toMatch(/^“Waffles” has no money amount,/);
    const score: Column = { id: 'score', label: 'Ada', types: ['numeric'], required: true, sourcePath: ['scores', 'ada'], matrix: { columnId: 'scores', instanceId: 'ada', valueType: 'numeric' } };
    expect(whyNotCopied([score], [loan], always, titleOf)).toBeNull();
  });
});
