import { describe, expect, it, vi } from 'vitest';
import { PARENTS_FIELD, SUB_ITEMS_FIELD, type NestingQuestion } from '../../services/nesting';
import type { DataRow } from '../../types/table';
import { nestingOf, whyNotClasses, whyNotPlaced, withClassesHere, type AskNesting } from './nesting';

const CLASS_ROWS: DataRow[] = [
  { id: 'milestone', full_name: 'Milestone', [SUB_ITEMS_FIELD]: ['task'] },
  { id: 'task', full_name: 'Task' },
  { id: 'bug', full_name: 'Bug', superclasses: ['task'] },
  { id: 'step', full_name: 'Step', [PARENTS_FIELD]: ['task', 'bug'] },
  { id: 'note', full_name: 'Note' },
];

/** Enough of the rule (sync_model/src/nesting.rs, tested there) for what the app does with its answers. */
const ask = ({ sub_items, parents, class_links, parent_class_ids: [parent], child_class_ids: [child] }: NestingQuestion) => {
  const is = (classId: string, allowed: string[]) => allowed.includes(classId) || class_links.some(([sub, above]) => sub === classId && allowed.includes(above));
  if (sub_items[parent] && !is(child, sub_items[parent])) return { field: SUB_ITEMS_FIELD, of_class_ids: [parent], allowed_class_ids: sub_items[parent] } as const;
  if (parents[child] && !is(parent, parents[child])) return { field: PARENTS_FIELD, of_class_ids: [child], allowed_class_ids: parents[child] } as const;
  return null;
};

const nameOf = (classId: string) => String(CLASS_ROWS.find((row) => row['id'] === classId)?.['full_name']);
const nesting = nestingOf(CLASS_ROWS, ask as unknown as AskNesting, nameOf);
const node = (id: string, classId: string | null, children: string[] = []): DataRow => ({ id, full_name: id, classes: classId ? [classId] : [], parent_child: children });

describe('what may be under what', () => {
  it('says which class allows what', () => {
    expect(nesting.whyNotUnder(node('Release', 'milestone'), [node('Fix', 'task'), node('Crash', 'bug')])).toBeNull();
    expect(nesting.whyNotUnder(node('Release', 'milestone'), [node('Fix', 'task'), node('Ideas', 'note')]))
      .toBe('Only Task items may be under “Release” (a rule of the class Milestone). “Ideas” has the class Note.');
    expect(nesting.whyNotUnder(node('Ideas', 'note'), [node('Look', 'step')]))
      .toBe('“Look” may only be under Task or Bug items (a rule of the class Step). “Ideas” has the class Note.');
  });

  it('holds nothing at the top level, without a class, or without any rule', () => {
    expect(nesting.whyNotUnder(undefined, [node('Look', 'step')])).toBeNull();
    expect(nesting.whyNotUnder(node('Release', 'milestone'), [node('Plain', null)])).toBeNull();
    const never = vi.fn();
    const free = nestingOf([{ id: 'note', full_name: 'Note', [SUB_ITEMS_FIELD]: [] }], never, nameOf);
    expect([free.hasRules, free.whyNotUnder(node('a', 'note'), [node('b', 'note')])]).toEqual([false, null]);
    expect(never).not.toHaveBeenCalled();
  });

  it('asks once for each pair of classes', () => {
    const counted = vi.fn(ask as unknown as AskNesting);
    const many = nestingOf(CLASS_ROWS, counted, nameOf);
    for (let at = 0; at < 50; at++) many.whyNotUnder(node('Release', 'milestone'), [node(`n${at}`, 'task')]);
    expect(counted).toHaveBeenCalledTimes(1);
  });

  it('gives a new item the first class that fits, under all its parents', () => {
    expect(nesting.classUnder([node('Release', 'milestone')], ['note', 'bug', 'task'])).toEqual(['bug']);
    expect(nesting.classUnder([node('Release', 'milestone')], ['note'])).toEqual([]);
    expect(nesting.classUnder([node('Fix', 'task'), node('Ideas', 'note')], ['step', 'note'])).toEqual(['note']);
  });

  it('looks at everything that is put somewhere, also under each other', () => {
    const nodes = [node('Fix', 'task', ['Look']), node('Look', 'step'), node('Ideas', 'note', ['Idle']), node('Idle', 'step')];
    expect(whyNotPlaced(nesting, node('Release', 'milestone'), nodes.slice(0, 2), ['Fix'])).toBeNull();
    expect(whyNotPlaced(nesting, node('Release', 'milestone'), nodes, ['Ideas'])).toMatch(/^Only Task items/);
    expect(whyNotPlaced(nesting, undefined, nodes, ['Fix', 'Ideas'])).toMatch(/^“Idle” may only be under/);
  });
});

describe('a change of classes', () => {
  const rows = [node('Release', 'milestone', ['Fix']), node('Fix', 'task', ['Look']), node('Look', 'step')];

  it('has to go with the parents and the sub-items', () => {
    expect(whyNotClasses(nesting, rows[1], ['bug'], rows)).toBeNull();
    expect(whyNotClasses(nesting, rows[1], ['note'], rows)).toMatch(/^Only Task items may be under “Release”/);
    expect(whyNotClasses(nesting, rows[1], ['note'], rows.slice(1))).toMatch(/^“Look” may only be under/);
    expect(whyNotClasses(nesting, rows[1], [], rows)).toBeNull();
  });

  it('need not mend what broke a rule before', () => {
    const before = [node('Release', 'milestone', ['Ideas']), node('Ideas', 'note', ['Look']), node('Look', 'step')];
    expect(whyNotClasses(nesting, before[1], ['milestone'], before)).toBeNull();
  });
});

describe('copies', () => {
  const byDepth = (parents: DataRow[]) => (parents.length === 0 ? ['milestone'] : nesting.classUnder(parents, ['step', 'task']));

  it('keep their classes, or none', () => {
    const nodes = [node('Fix', 'task', ['Plain']), node('Plain', null)];
    expect(withClassesHere(nodes, ['Fix'], undefined, false, byDepth)).toEqual(nodes);
  });

  it('without any said (a pasted list), or from another table, get those of new items at their place', () => {
    const list: DataRow[] = [{ id: 'a', parent_child: ['b'] }, { id: 'b', parent_child: ['c'] }, { id: 'c', parent_child: [] }];
    expect(withClassesHere(list, ['a'], undefined, false, byDepth).map((row) => row['classes'])).toEqual([['milestone'], ['task'], ['step']]);
    expect(withClassesHere([node('x', 'note')], ['x'], node('Release', 'milestone'), true, byDepth)[0]['classes']).toEqual(['task']);
  });
});
