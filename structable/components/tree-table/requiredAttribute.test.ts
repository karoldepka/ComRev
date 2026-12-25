import { describe, expect, it } from 'vitest';
import { columnSettingValue, withColumnSetting, type ApiCustomColumn } from '../../types/table';
import { describeFailures, ruleFailures } from '../../services/validation';
import { columnPropertyChanges } from './columnProperties';
import { requiredRule } from './useCellRules';
import type { Column } from './columns';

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
