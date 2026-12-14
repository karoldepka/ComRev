/**
 * Summaries of a view: a formula over all its rows, as a Sheets cell under a column would compute, e.g.
 * `COUNTIF(row.isAbstract)`, `SUMIF(_.status, "done", _.hours)`, `ROUND(AVERAGE(_.price), 2)`,
 * `COUNTIF(_.done) & " of " & COUNTA(_.full_name)`.
 *
 * Aggregates (COUNTIF, SUMIF, SUM, AVERAGE, …) take values of each row (what Sheets would take as a range); the rest
 * of the formula combines their results with the usual functions. Computed in two passes: each row's values are
 * collected for every aggregate in the formula, then the formula is evaluated once with the aggregates' results.
 */
import type { DataRow } from '../types/table';
import { FORMULA_FUNCTIONS, makeFormulaEngine, parseFormula, rowFieldOf, rowView, type AstNode } from './formula';
import { asText, SHEET_FUNCTIONS, sheetsEqual } from './sheetFunctions';

type Aggregate = (calls: unknown[][]) => unknown;

const CRITERION = /^(<=|>=|<>|<|>|=)(.*)$/s;
const isBlank = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/**
 * Whether a row's value meets a Sheets criterion: none = the value is set and not false/0; `">5"`, `"<>done"`,
 * `"=x"`; or a value it must equal (text without regard to case).
 */
export function meetsCriterion(value: unknown, criterion?: unknown): boolean {
  if (criterion === undefined) return !isBlank(value) && value !== false && value !== 0;
  const match = typeof criterion === 'string' ? CRITERION.exec(criterion) : null;
  if (!match) return sheetsEqual(value, criterion);
  const [, operator, operandText] = match;
  if (operator === '=') return sheetsEqual(value, operandText);
  if (operator === '<>') return !sheetsEqual(value, operandText);
  const operand = Number(operandText);
  const number = typeof value === 'number' ? value : Number(value);
  const bothNumbers = operandText.trim() !== '' && Number.isFinite(operand) && !isBlank(value) && Number.isFinite(number);
  const order = bothNumbers ? number - operand : asText(value).localeCompare(operandText, undefined, { sensitivity: 'base' });
  return operator === '<' ? order < 0 : operator === '>' ? order > 0 : operator === '<=' ? order <= 0 : order >= 0;
}

/**
 * The values of the rows meeting the criterion: `[range, criterion, valueRange?]` per row, as SUMIF takes them; or,
 * given a yes/no condition and values (`SUMIF(!_.done, _.hours)`), the values of the rows where it holds.
 */
const valuesWhere = (calls: unknown[][]) => calls.flatMap((args) => {
  const [range, criterion, values] = args;
  if (args.length === 2 && typeof range === 'boolean') return range ? [criterion] : [];
  return meetsCriterion(range, criterion) ? [values === undefined ? range : values] : [];
});

/** A Sheets function applied to every row's values together (as to a range). */
const overAllRows = (name: string): Aggregate => (calls) => (SHEET_FUNCTIONS[name] as (...values: unknown[]) => unknown)(...calls.flat());

const AGGREGATES: Record<string, Aggregate> = {
  COUNTIF: (calls) => calls.filter(([range, criterion]) => meetsCriterion(range, criterion)).length,
  SUMIF: (calls) => SHEET_FUNCTIONS.SUM(...(valuesWhere(calls) as never[])),
  AVERAGEIF: (calls) => SHEET_FUNCTIONS.AVERAGE(...(valuesWhere(calls) as never[])),
  ...Object.fromEntries(['SUM', 'AVERAGE', 'MIN', 'MAX', 'MEDIAN', 'COUNT', 'COUNTA', 'PRODUCT'].map((name) => [name, overAllRows(name)])),
};
export const SUMMARY_FUNCTIONS = [...new Set([...Object.keys(AGGREGATES), ...FORMULA_FUNCTIONS])];

/** What the engine's aggregate calls do: collect a row's values, or give the result computed from all of them. */
type Pass = { collecting: true; calls: unknown[][][] } | { collecting: false; results: unknown[] };
let pass: Pass = { collecting: false, results: [] };

const engine = makeFormulaEngine({
  ...SHEET_FUNCTIONS,
  ...Object.fromEntries(Object.keys(AGGREGATES).map((name) => [name, (callId: number, ...args: unknown[]) => {
    if (!pass.collecting) return pass.results[callId];
    pass.calls[callId].push(args);
    return 0;
  }])),
});

/** The aggregate calls of the tree in order, checking that rows are read only inside them (and not nested). */
function aggregateCalls(ast: AstNode): AstNode[] {
  const calls: AstNode[] = [];
  const visit = (node: unknown, insideAggregate: boolean) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((item) => visit(item, insideAggregate)); return; }
    const astNode = node as AstNode;
    const isAggregate = astNode.type === 'FunctionCall' && String(astNode.name) in AGGREGATES;
    if (isAggregate && insideAggregate) throw new Error(`${String(astNode.name)} inside another total: each takes values of a row`);
    if (!insideAggregate && !isAggregate && rowFieldOf(astNode) !== undefined) {
      throw new Error(`_.${rowFieldOf(astNode)} outside a total: which row? (e.g. SUM(_.${rowFieldOf(astNode)}))`);
    }
    if (isAggregate) calls.push(astNode);
    Object.values(astNode).forEach((child) => visit(child, insideAggregate || isAggregate));
  };
  visit(ast, false);
  return calls;
}

export type SummaryFormula = {
  /** Field ids the summary reads from each row. */
  fieldIds: string[];
  /** The summary over these rows (each holding the fields it reads). Throws when it cannot be computed. */
  evaluate: (rows: DataRow[]) => unknown;
};

/** Parses a summary formula; throws (with a message for the user) when it is not one. */
export function compileSummary(text: string): SummaryFormula {
  const { expression, ast, fieldIds } = parseFormula(engine, SUMMARY_FUNCTIONS, text);
  const calls = aggregateCalls(ast);
  if (calls.length === 0) throw new Error('a summary needs a total over the rows, e.g. COUNTIF(_.done) or SUM(_.hours)');
  // Each call learns its place, so both passes match its values and its result.
  calls.forEach((call, callId) => {
    const args = (call.args as AstNode[] | undefined) ?? [];
    if (!(args[0]?.type === 'Literal' && args[0].callId)) call.args = [{ type: 'Literal', value: callId, callId: true }, ...args];
  });
  return {
    fieldIds,
    evaluate: (rows) => {
      const collecting: Pass = { collecting: true, calls: calls.map(() => []) };
      try {
        pass = collecting;
        for (const row of rows) {
          const view = rowView(row);
          try {
            expression.evalSync({ _: view, row: view });
          } catch {
            // What combines the totals cannot be computed from the placeholders; every total's values are in.
          }
        }
        const results = calls.map((call, callId) => AGGREGATES[String(call.name)](collecting.calls[callId]));
        pass = { collecting: false, results };
        const empty = rowView({});
        const result = expression.evalSync({ _: empty, row: empty });
        if (typeof result === 'number' && !Number.isFinite(result)) throw new Error('not a number');
        return result;
      } finally {
        pass = { collecting: false, results: [] };
      }
    },
  };
}

/** The error a summary formula has, or null when it parses. */
export function summaryError(text: string): string | null {
  try {
    compileSummary(text);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
