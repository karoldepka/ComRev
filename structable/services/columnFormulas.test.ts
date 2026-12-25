import { describe, expect, it } from 'vitest';
import type { DataRow } from '../types/table';
import { columnFormulaError, columnFormulaEvaluators, compileColumnFormula, compileColumnFormulas, readsOtherRows } from './columnFormulas';

/** A node of the outline: its own fields, and its children's ids. */
const node = (id: string, fields: DataRow = {}, children: string[] = []): DataRow => ({ id, ...fields, parent_child: children });

/**
 * parent (hours 1)
 * ├── a (hours 2)
 * └── b (hours 3)
 *     └── g (hours 4)
 */
const outline = (): DataRow[] => [
  node('parent', { hours: 1, full_name: 'Parent' }, ['a', 'b']),
  node('a', { hours: 2, full_name: 'A' }),
  node('b', { hours: '3', full_name: 'B' }, ['g']),
  node('g', { hours: 4, full_name: 'G' }),
];

/** The columns' values over `rows`, by column id then row id; an error as `error: <message>`. */
function valuesOf(columns: Record<string, string>, rows: DataRow[]): Record<string, Record<string, unknown>> {
  const compiled = compileColumnFormulas(Object.entries(columns).map(([id, expression]) => ({ id, expression })));
  const evaluators = columnFormulaEvaluators(compiled, rows);
  return Object.fromEntries(Object.keys(columns).map((columnId) => [columnId, Object.fromEntries(rows.map((row) => {
    try {
      return [row.id, evaluators.get(columnId)?.(row)];
    } catch (error) {
      return [row.id, `error: ${error instanceof Error ? error.message : String(error)}`];
    }
  }))]));
}

describe('rollup formulas: the nodes under a row as lists', () => {
  it('adds up the children', () => {
    expect(valuesOf({ total: 'SUM(children.hours)' }, outline()).total).toEqual({ parent: 5, a: 0, b: 4, g: 0 });
  });

  it('adds up everything under a row', () => {
    expect(valuesOf({ under: 'SUM(descendants.hours)' }, outline()).under).toEqual({ parent: 9, a: 0, b: 4, g: 0 });
  });

  it('rolls a column up over itself (its own value plus its subtree’s)', () => {
    expect(valuesOf({ total: '_.hours + SUM(children.total)' }, outline()).total).toEqual({ parent: 10, a: 2, b: 7, g: 4 });
  });

  it('reads other calculated columns of the nodes under it', () => {
    const values = valuesOf({ double: '_.hours * 2', doubled: 'SUM(children.double)' }, outline());
    expect(values.doubled).toEqual({ parent: 10, a: 0, b: 8, g: 0 });
  });

  it('works with the other Sheets functions (counting, average, maximum, joining)', () => {
    const values = valuesOf({
      count: 'COUNTA(descendants.full_name)',
      average: 'AVERAGE(children.hours)',
      max: 'MAX(descendants.hours)',
      names: 'TEXTJOIN(", ", TRUE, children.full_name)',
    }, outline());
    expect(values.count.parent).toBe(3);
    expect(values.average.parent).toBe(2.5);
    expect(values.max.parent).toBe(4);
    expect(values.names.parent).toBe('A, B');
  });

  it('reads fields whose ids are not plain words', () => {
    const rows = [node('parent', {}, ['a']), node('a', { 'time-spent': 7 })];
    expect(valuesOf({ total: 'SUM(children["time-spent"])' }, rows).total.parent).toBe(7);
  });

  it('counts a node under a row once, also when it shows under two parents', () => {
    const rows = [node('top', {}, ['a', 'b']), node('a', { hours: 1 }, ['shared']), node('b', { hours: 1 }, ['shared']), node('shared', { hours: 5 })];
    expect(valuesOf({ under: 'SUM(descendants.hours)' }, rows).under.top).toBe(7);
  });

  it('is an error, not a quietly wrong total, when a node under the row is not loaded', () => {
    const rows = outline().filter((row) => row.id !== 'g');
    const values = valuesOf({ under: 'SUM(descendants.hours)', total: 'SUM(children.hours)' }, rows);
    expect(values.under.parent).toMatch(/^error: a node under it not loaded here/);
    expect(values.under.b).toMatch(/^error: a node under it not loaded here/);
    // Only the rows reading what is missing: a's children are all here, and the parent's are too.
    expect(values.under.a).toBe(0);
    expect(values.total.parent).toBe(5);
  });

  it('is an error when a column needs its own result (nodes under each other in a circle)', () => {
    const rows = [node('x', { hours: 1 }, ['y']), node('y', { hours: 1 }, ['x'])];
    expect(valuesOf({ total: '_.hours + SUM(children.total)' }, rows).total.x).toMatch(/loop/);
  });

  it('gives each row its own result (remembered results do not leak between rows)', () => {
    const rows = outline();
    const evaluate = columnFormulaEvaluators(compileColumnFormulas([{ id: 'total', expression: '_.hours + SUM(children.total)' }]), rows).get('total')!;
    expect(rows.map((row) => evaluate(row))).toEqual([10, 2, 7, 4]);
    expect(rows.map((row) => evaluate(row))).toEqual([10, 2, 7, 4]);
  });

  it('follows a change: new rows give new results', () => {
    const compiled = compileColumnFormulas([{ id: 'total', expression: '_.hours + SUM(children.total)' }]);
    const before = outline();
    expect(columnFormulaEvaluators(compiled, before).get('total')!(before[0])).toBe(10);
    const after = before.map((row) => (row.id === 'g' ? { ...row, hours: 10 } : row));
    expect(columnFormulaEvaluators(compiled, after).get('total')!(after[0])).toBe(16);
  });
});

describe('column formulas', () => {
  it('tells which formulas read other rows (the table then recalculates them when any row changes)', () => {
    expect(readsOtherRows(compileColumnFormula('_.price * _.count'))).toBe(false);
    expect(readsOtherRows(compileColumnFormula('SUM(children.price)'))).toBe(true);
    expect(readsOtherRows(new Error('broken'))).toBe(false);
  });

  it('knows the fields read from the nodes under a row', () => {
    const formula = compileColumnFormula('_.own + SUM(children.a) + MAX(descendants["b-c"], children.a)');
    expect(formula.fieldIds).toEqual(['own']);
    expect(formula.namedFieldIds).toEqual({ children: ['a'], descendants: ['b-c'] });
  });

  it('accepts children and descendants, and still refuses unknown names', () => {
    expect(columnFormulaError('SUM(children.hours) + SUM(descendants.hours)')).toBeNull();
    expect(columnFormulaError('SUM(parents.hours)')).toMatch(/unknown name "parents"/);
    expect(columnFormulaError('SUM(children.hours')).not.toBeNull();
  });

  it('keeps plain row formulas as they were', () => {
    expect(valuesOf({ price: '_.price * _.count' }, [node('r', { price: '2.5', count: 4 })]).price.r).toBe(10);
  });

  it('makes a broken formula an error on every row (never the stored value)', () => {
    const values = valuesOf({ broken: 'SUM(' }, [node('r', { broken: 42 })]);
    expect(values.broken.r).toMatch(/^error: /);
  });
});
