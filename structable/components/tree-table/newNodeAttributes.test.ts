import { describe, expect, it } from 'vitest';
import { attributeMatches, attributeValues, newNodeAttributes, yesNoChoices, type AttributeRules } from './newNodeAttributes';
import { CLASSES_COL_ID, FULL_NAME_COL_ID, rowClassIds, type Column } from './columns';

const name: Column = { id: FULL_NAME_COL_ID, label: 'Full Name', types: ['text'] };
const stars: Column = { id: 'stars_7d', label: 'Stars 7d', types: ['numeric'] };
const notes: Column = { id: 'notes', label: 'Notes', types: ['text'] };
const done: Column = { id: 'done', label: 'Done', types: ['boolean'] };
const due: Column = { id: 'due', label: 'Due date', types: ['timestamptz'] };
const owner: Column = { id: 'owner', label: 'Owner', types: ['reference'], refTableId: 'people' };
const total: Column = { id: 'total', label: 'Total', types: ['numeric'], formula: 'stars_7d * 2' };
const group: Column = { id: 'group', label: 'Group', isGroup: true };
const locked: Column = { id: 'locked', label: 'Locked', types: ['text'] };
const created: Column = { id: 'when_created', label: 'When created', types: ['timestamptz'] };
const readOnly: Column = { id: 'stars', label: 'Stars', types: ['numeric'], readOnly: true };
const nested: Column = { id: 'stars_diff__7d', label: 'Stars diff 7d', types: ['numeric'], sourcePath: ['stars_diff', '7d'] };
const columns = [name, stars, notes, done, due, owner, total, group, locked, created, readOnly, nested];

/** `notes` belongs to class "task" only; `locked` is read-only. */
const rules: AttributeRules = {
  isEditable: (columnId) => columnId !== 'locked',
  hasAttribute: (row, columnId) => columnId !== 'notes' || rowClassIds(row).includes('task'),
};

describe('newNodeAttributes', () => {
  it('lists the value columns a new node of the classes has, in the table order', () => {
    expect(newNodeAttributes(columns, ['task'], rules).map((column) => column.id)).toEqual(['stars_7d', 'notes', 'done', 'due', 'owner']);
  });

  it('lists the required ones first', () => {
    const ordered = newNodeAttributes([stars, notes, { ...due, required: true }], ['task'], rules).map((column) => column.id);
    expect(ordered).toEqual(['due', 'stars_7d', 'notes']);
  });

  it('leaves out the attributes of other classes', () => {
    expect(newNodeAttributes(columns, ['project'], rules).map((column) => column.id)).toEqual(['stars_7d', 'done', 'due', 'owner']);
  });

  it('leaves out the node\'s classes and children, though they hold node links too', () => {
    const classes: Column = { id: CLASSES_COL_ID, label: 'Classes', types: ['reference'], refTableId: 'classes' };
    const children: Column = { id: 'parent_child', label: 'Children', types: ['reference'], refTableId: 'items' };
    expect(newNodeAttributes([classes, children, owner], [], rules).map((column) => column.id)).toEqual(['owner']);
  });

  it('asks about a node holding just the chosen classes', () => {
    const seen: unknown[] = [];
    newNodeAttributes([stars], ['a', 'b'], { isEditable: () => true, hasAttribute: (row) => { seen.push(row[CLASSES_COL_ID]); return true; } });
    expect(seen).toEqual([['a', 'b']]);
  });
});

describe('attributeMatches', () => {
  it('finds by the starts of the words of the name, any case', () => {
    expect(attributeMatches(stars, 'st 7')).toBe(true);
    expect(attributeMatches(stars, 'STARS')).toBe(true);
    expect(attributeMatches(due, 'date')).toBe(true);
    expect(attributeMatches(due, 'ate')).toBe(false);
    expect(attributeMatches(stars, '')).toBe(true);
  });
});

describe('attributeValues', () => {
  it('reads each typed text as its cell would', () => {
    const { values, errors } = attributeValues([stars, notes, done], { stars_7d: '1234.5', notes: 'hello', done: 'yes' });
    expect(values).toEqual({ stars_7d: 1234.5, notes: 'hello', done: true });
    expect(errors).toEqual({});
  });

  it('keeps picked nodes: the one picked, or a list where the column holds several', () => {
    const team: Column = { ...owner, id: 'team', label: 'Team' };
    const { values } = attributeValues([owner, team, stars], {}, { owner: ['p1'], team: ['p1', 'p2'] }, (column) => column.id === 'team');
    expect(values).toEqual({ owner: 'p1', team: ['p1', 'p2'] });
    expect(attributeValues([owner], {}, { owner: [] }).values).toEqual({});
  });

  it('asks for a required attribute left empty, typed or picked', () => {
    const { values, errors } = attributeValues([{ ...stars, required: true }, { ...owner, required: true }, notes], { stars_7d: ' ' }, {});
    expect(values).toEqual({});
    expect(Object.keys(errors)).toEqual(['stars_7d', 'owner']);
    expect(errors.stars_7d).toMatch(/^Required/);
  });

  it('leaves blank ones out', () => {
    expect(attributeValues([stars, notes], { stars_7d: '  ', notes: '' })).toEqual({ values: {}, errors: {} });
  });

  it('keeps an unreadable text as an error of its attribute, not a value', () => {
    const { values, errors } = attributeValues([stars, due], { stars_7d: 'many', due: 'someday' });
    expect(values).toEqual({});
    expect(errors.stars_7d).toMatch(/not a number/);
    expect(errors.due).toMatch(/not a date/);
  });
});

describe('yesNoChoices', () => {
  it('starts with not set', () => {
    expect(yesNoChoices(done).map((choice) => choice.text)).toEqual(['', 'yes', 'no']);
    expect(yesNoChoices({ ...done, types: ['boolean', 'tristate'] })[0].label).toBe('Not set');
  });
});
