/**
 * A table's calculated columns: each column's formula compiled once, then evaluated per row.
 *
 * Besides its own row (`_.hours`), a column's formula can read the nodes under it, as lists, the way Sheets reads a
 * range: `children.hours` is the hours of the row's children, `descendants.hours` of everything under it. So
 * `SUM(children.hours)`, `AVERAGE(descendants.score)`, `COUNTA(children.full_name)`, `MAX(children.when_due)`.
 * A list holds calculated columns' values too, so a column can roll up over itself: `_.hours + SUM(children.total)`.
 */
import type { DataRow } from '../types/table';
import logger from '../utils/logger';
import { compileFormula, formulaValue, type Formula } from './formula';
import { childIdsOf } from './rowTree';

/** Names a column's formula can use for the nodes under its row. */
export const TREE_FORMULA_NAMES = ['children', 'descendants'] as const;

/** A calculated column's value for a row; throws (with a message for the user) when it has none. */
export type ColumnFormula = (row: DataRow) => unknown;

type FormulaColumn = { id: string; expression?: string | null };
type Outcome = { value: unknown } | { error: unknown };

/** Parses a calculated column's formula; throws (with a message for the user) when it is not one. */
export const compileColumnFormula = (text: string): Formula => compileFormula(text, TREE_FORMULA_NAMES);

/** The error a calculated column's formula has, or null when it parses. */
export function columnFormulaError(text: string): string | null {
  try {
    compileColumnFormula(text);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Whether the formula reads other rows (the nodes under its row): its values change when they do. */
export const readsOtherRows = (formula: Formula | Error): boolean =>
  !(formula instanceof Error) && Object.keys(formula.namedFieldIds).length > 0;

/** The formulas of the columns that have one (by column id), or why one cannot be used. */
export function compileColumnFormulas(columns: readonly FormulaColumn[]): Map<string, Formula | Error> {
  const compiled = new Map<string, Formula | Error>();
  for (const column of columns) {
    const text = column.expression?.trim();
    if (!text) continue;
    try {
      compiled.set(column.id, compileColumnFormula(text));
    } catch (err) {
      // Its cells show the error (not the stored value, which would pass for a result).
      logger.warn({ err, columnId: column.id, expression: text }, 'invalid column formula');
      compiled.set(column.id, err instanceof Error ? err : new Error(String(err)));
    }
  }
  return compiled;
}

const idOf = (row: DataRow) => String(row['id'] ?? '');
const LOOP = 'the formula needs its own result (a loop)';

/**
 * The columns' values per row. `rows`: the table's rows the formulas reading other rows see (null when none reads
 * them); a node under a row that is not among them makes that row's value an error, never a quietly wrong total.
 */
export function columnFormulaEvaluators(compiled: Map<string, Formula | Error>, rows: readonly DataRow[] | null): Map<string, ColumnFormula> {
  const evaluators = new Map<string, ColumnFormula>();
  const rowById = new Map((rows ?? []).map((row) => [idOf(row), row]));
  /** Results of the formulas reading other rows, per row object (a changed row is a new object). */
  const outcomes = new WeakMap<DataRow, Map<string, Outcome>>();
  const evaluating = new Set<string>();

  const valueOf = (row: DataRow, fieldId: string): unknown => {
    const evaluate = evaluators.get(fieldId);
    if (evaluate) return evaluate(row);
    return Object.prototype.hasOwnProperty.call(row, fieldId) ? formulaValue(row[fieldId]) : null;
  };
  const nodesUnder = (row: DataRow, deep: boolean): DataRow[] => {
    const found: DataRow[] = [];
    const seen = new Set([idOf(row)]);
    let missing = 0;
    const visit = (parent: DataRow) => {
      for (const childId of childIdsOf(parent)) {
        if (seen.has(childId)) continue;
        seen.add(childId);
        const child = rowById.get(childId);
        if (!child) { missing += 1; continue; }
        found.push(child);
        if (deep) visit(child);
      }
    };
    visit(row);
    if (missing > 0) {
      throw new Error(`${missing === 1 ? 'a node' : `${missing} nodes`} under it not loaded here (zoom into it, or show the whole outline)`);
    }
    return found;
  };
  /** `children` / `descendants` as the formula reads them: each field it reads, as the list of their values. */
  const listsFor = (row: DataRow, formula: Formula): Record<string, Record<string, unknown[]>> =>
    Object.fromEntries(Object.entries(formula.namedFieldIds).map(([name, fieldIds]) => {
      const nodes = nodesUnder(row, name === 'descendants');
      return [name, Object.fromEntries(fieldIds.map((fieldId) => [fieldId, nodes.map((node) => valueOf(node, fieldId))]))];
    }));
  const overOtherRows = (columnId: string, formula: Formula): ColumnFormula => (row) => {
    let byColumn = outcomes.get(row);
    if (!byColumn) outcomes.set(row, byColumn = new Map());
    const known = byColumn.get(columnId);
    if (known) {
      if ('error' in known) throw known.error;
      return known.value;
    }
    const key = `${idOf(row)}\u0000${columnId}`;
    if (evaluating.has(key)) throw new Error(LOOP);
    evaluating.add(key);
    try {
      const value = formula.evaluate(row, listsFor(row, formula));
      byColumn.set(columnId, { value });
      return value;
    } catch (error) {
      byColumn.set(columnId, { error });
      throw error;
    } finally {
      evaluating.delete(key);
    }
  };

  for (const [columnId, formula] of compiled) {
    if (formula instanceof Error) evaluators.set(columnId, () => { throw formula; });
    else if (readsOtherRows(formula)) evaluators.set(columnId, overOtherRows(columnId, formula));
    else evaluators.set(columnId, (row) => formula.evaluate(row));
  }
  return evaluators;
}
