/**
 * Formulas of calculated columns and validation rules, e.g. `_.price * _.count` or `round(_.a / _.b, 2)`.
 *
 * Evaluated by jexl, a sandboxed expression language (no access to the page, the network or JS globals):
 * a table's formulas come from whoever edits its columns, so they must not run as code in every viewer's browser.
 *
 * `_` is the row: `_.field_id`, or `_["field-id"]` for ids that are not plain words. Numeric text counts as a number,
 * and an empty field as null (so `_.a + _.b` adds when b is empty, as in a spreadsheet).
 *
 * Arithmetic is on the decimals as written (utils/decimal.ts): 0.1 + 0.2 is 0.3 and 19.99 * 3 is 59.97, and a result
 * is given at 15 significant digits, as Sheets gives it (1/3 * 3 is 1).
 */
import { Jexl } from 'jexl';

/** A formula engine (a Jexl instance). */
type Engine = InstanceType<typeof Jexl>;
import type { DataRow } from '../types/table';
import { cleanResult, dividedBy, floorDivision, minus, plus, power, remainder, times } from '../utils/decimal';
import { asText, SHEET_FUNCTION_ALIASES, SHEET_FUNCTIONS, sheetsEqual } from './sheetFunctions';

/** Names a formula can use besides the row's fields; `row` is the older spelling of `_`. */
export const FORMULA_ROW_NAMES = ['_', 'row'] as const;

/** Functions a formula can call (Google Sheets' basic ones, by their Sheets names); listed in the formula editors' hint. */
export const FORMULA_FUNCTIONS = Object.keys(SHEET_FUNCTIONS);

/** The function a name in a formula means among `known`: any case (`sum`, `SUM`), or an earlier name (`avg`). */
function canonicalFunction(name: string, known: readonly string[]): string | undefined {
  const upper = name.toUpperCase();
  if (known.includes(upper)) return upper;
  const alias = SHEET_FUNCTION_ALIASES[name.toLowerCase()];
  return alias && known.includes(alias) ? alias : undefined;
}

type FormulaFunction = (...args: never[]) => unknown;

/** Whether `+` adds (numbers, blanks, TRUE/FALSE) rather than joins text, as JS's own `+` decides. */
const adds = (value: unknown): boolean => value === null || ['number', 'boolean', 'undefined'].includes(typeof value);

type NumberOperation = (left: number, right: number) => number;

/**
 * jexl's arithmetic operators (same signs and precedence) on exact decimals. Operands are read as JS reads them
 * (blank as 0, TRUE as 1, "3" as 3); `+` with text still joins it, as JS's `+` does.
 */
const DECIMAL_OPERATORS: [string, number, NumberOperation][] = [
  ['+', 30, plus],
  ['-', 30, minus],
  ['*', 40, times],
  ['/', 40, dividedBy],
  ['//', 40, floorDivision],
  ['%', 50, remainder],
  ['^', 50, power],
];

function addDecimalArithmetic(engine: Engine): void {
  for (const [operator, precedence, operation] of DECIMAL_OPERATORS) {
    engine.addBinaryOp(operator, precedence, (left: unknown, right: unknown) => {
      if (operator === '+' && !(adds(left) && adds(right))) return String(left) + String(right);
      return operation(Number(left), Number(right));
    });
  }
}

/** A formula engine with these functions, Sheets' operators and decimal arithmetic. */
export function makeFormulaEngine(functions: Record<string, FormulaFunction>): Engine {
  const engine = new Jexl();
  addDecimalArithmetic(engine);
  for (const [name, fn] of Object.entries(functions)) engine.addFunction(name, fn as (...args: unknown[]) => unknown);
  // Sheets' operators: & joins text, = and <> compare (as Sheets does: text without regard to case). & binds looser
  // than + and tighter than comparisons, as in Sheets.
  engine.addBinaryOp('&', 25, (left: unknown, right: unknown) => asText(left) + asText(right));
  engine.addBinaryOp('=', 20, (left: unknown, right: unknown) => sheetsEqual(left, right));
  engine.addBinaryOp('<>', 20, (left: unknown, right: unknown) => !sheetsEqual(left, right));
  engine.addUnaryOp(NEGATION, (value: unknown) => -Number(value));
  return engine;
}

/** A minus before something other than a number, for jexl, which knows only negative numbers (-5) and a - b. */
const NEGATION = '\u2212';
/** Text in quotes, or a sign where a value is due (at the start, after an operator or an opening bracket). */
const QUOTED_OR_SIGN = /"(?:\\"|[^"])*"|'(?:\\'|[^'])*'|(?<=^\s*|[-+*/%^&=<>(,[?:|]\s*)([-+])(\s*)(?=(.?))/gs;

/** `-(a + b)`, `3 * -_.x` and `+5` as the engine reads them. */
const withSigns = (text: string): string => text.replace(QUOTED_OR_SIGN, (match, sign?: string, _space?: string, next?: string) => {
  if (!sign) return match;
  if (sign === '+') return '';
  return next && /[\d.]/.test(next) ? '-' : NEGATION;
});

const jexl = makeFormulaEngine(SHEET_FUNCTIONS);

const NUMERIC_TEXT = /^\s*-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;

/** A field's value as a formula sees it: numeric text as a number, empty as null. */
export function formulaValue(value: unknown): unknown {
  if (value === undefined || value === '') return null;
  if (typeof value === 'string' && NUMERIC_TEXT.test(value)) return Number(value);
  return value;
}

/** The row as `_`: only its own fields (nothing inherited), each read as formulaValue. */
export function rowView(row: DataRow): DataRow {
  return new Proxy(row, {
    get: (target, key) => (typeof key === 'string' && Object.prototype.hasOwnProperty.call(target, key) ? formulaValue(target[key]) : null),
  });
}

export type AstNode = { type?: string; value?: unknown; from?: AstNode; subject?: AstNode; expr?: AstNode; relative?: boolean; [key: string]: unknown };

/** Every node of a jexl syntax tree. */
export function* astNodes(node: unknown): Generator<AstNode> {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) yield* astNodes(item);
    return;
  }
  yield node as AstNode;
  for (const child of Object.values(node)) yield* astNodes(child);
}

const isRowName = (node: AstNode | undefined) =>
  node?.type === 'Identifier' && !node.from && FORMULA_ROW_NAMES.includes(node.value as typeof FORMULA_ROW_NAMES[number]);

export type Formula = {
  text: string;
  /** The formula's result for a row; `extra` adds names (e.g. a rule's `value`). Throws when it cannot be computed. */
  evaluate: (row: DataRow, extra?: Record<string, unknown>) => unknown;
  /** Field ids the formula reads (`_.id` and `_["id"]`). */
  fieldIds: string[];
  /** Field ids read from each extra name (`children.hours`: children → hours); only names it reads fields of. */
  namedFieldIds: Record<string, string[]>;
};

/** The field a node of the tree reads from what `isSubject` accepts (`x.id`, `x["id"]`), if it is such a read. */
function fieldReadOf(node: AstNode, isSubject: (subject: AstNode | undefined) => boolean): string | undefined {
  if (node.type === 'Identifier' && isSubject(node.from)) return String(node.value);
  if (node.type === 'FilterExpression' && !node.relative && isSubject(node.subject) && node.expr?.type === 'Literal') {
    return String(node.expr.value);
  }
  return undefined;
}

/** The field a node of the tree reads from the row (`_.id`, `_["id"]`), if it is such a read. */
export const rowFieldOf = (node: AstNode): string | undefined => fieldReadOf(node, isRowName);

const LOGICAL_NAMES: Record<string, boolean | undefined> = { TRUE: true, FALSE: false };

export type ParsedFormula = {
  expression: ReturnType<Engine['compile']>;
  ast: AstNode;
  fieldIds: string[];
  namedFieldIds: Record<string, string[]>;
};

/**
 * Parses a formula for `engine`, whose functions are `functionNames`. Throws (with a message for the user) on a
 * syntax error or on an unknown name, e.g. `price` instead of `_.price` — which would otherwise quietly be empty.
 */
export function parseFormula(engine: Engine, functionNames: readonly string[], text: string, extraNames: readonly string[] = []): ParsedFormula {
  // Written as in Sheets ("=SUM(…)"): the leading = only marks a formula.
  const expression = engine.compile(withSigns(text.trim().replace(/^=(?!=)/, '')));
  const ast = (expression as unknown as { _getAst: () => AstNode })._getAst();
  const fieldIds = new Set<string>();
  const namedFieldIds: Record<string, string[]> = {};
  for (const node of astNodes(ast)) {
    const fieldId = rowFieldOf(node);
    if (fieldId !== undefined) fieldIds.add(fieldId);
    for (const name of extraNames) {
      const namedField = fieldReadOf(node, (subject) => subject?.type === 'Identifier' && !subject.from && subject.value === name);
      if (namedField !== undefined && !(namedFieldIds[name] ??= []).includes(namedField)) namedFieldIds[name].push(namedField);
    }
    // TRUE and FALSE as Sheets writes them (any case): the logical values, as jexl's true and false.
    const logical = node.type === 'Identifier' && !node.from && !node.relative ? LOGICAL_NAMES[String(node.value).toUpperCase()] : undefined;
    if (logical !== undefined) {
      node.type = 'Literal'; // the tree is the one evaluated
      node.value = logical;
      continue;
    }
    if (node.type === 'Identifier' && !node.from && !node.relative) {
      const name = String(node.value);
      if (!FORMULA_ROW_NAMES.includes(name as typeof FORMULA_ROW_NAMES[number]) && !extraNames.includes(name)) {
        throw new Error(`unknown name "${name}" (a field is written _.${name})`);
      }
    }
    if (node.type === 'FunctionCall') {
      const name = canonicalFunction(String(node.name), functionNames);
      if (!name) throw new Error(`unknown function "${String(node.name)}" (available: ${functionNames.join(', ')})`);
      node.name = name; // the tree is the one evaluated: any spelling calls the function
    }
  }
  return { expression, ast, fieldIds: [...fieldIds], namedFieldIds };
}

/** Parses a formula of a row (a calculated column, a rule); see parseFormula for the errors it throws. */
export function compileFormula(text: string, extraNames: readonly string[] = []): Formula {
  const { expression, fieldIds, namedFieldIds } = parseFormula(jexl, FORMULA_FUNCTIONS, text, extraNames);
  return {
    text,
    fieldIds,
    namedFieldIds,
    evaluate: (row, extra) => {
      const view = rowView(row);
      return finishedResult(expression.evalSync({ _: view, row: view, ...extra }));
    },
  };
}

/**
 * A formula's result as it is shown and kept: a number at 15 significant digits (what only binary digits make goes);
 * not a number (after a division by 0) is an error.
 */
export function finishedResult(result: unknown): unknown {
  if (typeof result !== 'number') return result;
  if (!Number.isFinite(result)) throw new Error('not a number');
  return cleanResult(result);
}

/** The error a formula has, or null when it parses. */
export function formulaError(text: string, extraNames: readonly string[] = []): string | null {
  try {
    compileFormula(text, extraNames);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** How a field is written in a formula: `_.id`, or `_["id"]` when the id is not a plain word. */
export function formulaFieldRef(fieldId: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(fieldId) ? `_.${fieldId}` : `_[${JSON.stringify(fieldId)}]`;
}
