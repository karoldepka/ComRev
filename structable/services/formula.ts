/**
 * Formulas of calculated columns and validation rules, e.g. `_.price * _.count` or `round(_.a / _.b, 2)`.
 *
 * Evaluated by jexl, a sandboxed expression language (no access to the page, the network or JS globals):
 * a table's formulas come from whoever edits its columns, so they must not run as code in every viewer's browser.
 *
 * `_` is the row: `_.field_id`, or `_["field-id"]` for ids that are not plain words. Numeric text counts as a number,
 * and an empty field as null (so `_.a + _.b` adds when b is empty, as in a spreadsheet).
 */
import { Jexl } from 'jexl';
import type { DataRow } from '../types/table';
import { asText, SHEET_FUNCTION_ALIASES, SHEET_FUNCTIONS, sheetsEqual } from './sheetFunctions';

/** Names a formula can use besides the row's fields; `row` is the older spelling of `_`. */
export const FORMULA_ROW_NAMES = ['_', 'row'] as const;

/** Functions a formula can call (Google Sheets' basic ones, by their Sheets names); listed in the formula editors' hint. */
export const FORMULA_FUNCTIONS = Object.keys(SHEET_FUNCTIONS);

/** The function a name in a formula means: any case (`sum`, `SUM`), or an earlier name (`avg`). */
function canonicalFunction(name: string): string | undefined {
  const upper = name.toUpperCase();
  if (upper in SHEET_FUNCTIONS) return upper;
  return SHEET_FUNCTION_ALIASES[name.toLowerCase()];
}

const jexl = new Jexl();
for (const [name, fn] of Object.entries(SHEET_FUNCTIONS)) jexl.addFunction(name, fn as (...args: unknown[]) => unknown);
// Sheets' operators: & joins text, = and <> compare (as Sheets does: text without regard to case). & binds looser
// than + and tighter than comparisons, as in Sheets.
jexl.addBinaryOp('&', 25, (left: unknown, right: unknown) => asText(left) + asText(right));
jexl.addBinaryOp('=', 20, (left: unknown, right: unknown) => sheetsEqual(left, right));
jexl.addBinaryOp('<>', 20, (left: unknown, right: unknown) => !sheetsEqual(left, right));

const NUMERIC_TEXT = /^\s*-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;

/** A field's value as a formula sees it: numeric text as a number, empty as null. */
export function formulaValue(value: unknown): unknown {
  if (value === undefined || value === '') return null;
  if (typeof value === 'string' && NUMERIC_TEXT.test(value)) return Number(value);
  return value;
}

/** The row as `_`: only its own fields (nothing inherited), each read as formulaValue. */
function rowView(row: DataRow): DataRow {
  return new Proxy(row, {
    get: (target, key) => (typeof key === 'string' && Object.prototype.hasOwnProperty.call(target, key) ? formulaValue(target[key]) : null),
  });
}

type AstNode = { type?: string; value?: unknown; from?: AstNode; subject?: AstNode; expr?: AstNode; relative?: boolean; [key: string]: unknown };

/** Every node of a jexl syntax tree. */
function* astNodes(node: unknown): Generator<AstNode> {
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
};

/**
 * Parses a formula. Throws (with a message for the user) on a syntax error or on an unknown name,
 * e.g. `price` instead of `_.price` — which would otherwise quietly be empty on every row.
 */
export function compileFormula(text: string, extraNames: readonly string[] = []): Formula {
  // Written as in Sheets ("=SUM(…)"): the leading = only marks a formula.
  const expression = jexl.compile(text.trim().replace(/^=(?!=)/, ''));
  const ast = (expression as unknown as { _getAst: () => unknown })._getAst();
  const fieldIds = new Set<string>();
  for (const node of astNodes(ast)) {
    if (node.type === 'Identifier' && isRowName(node.from)) fieldIds.add(String(node.value));
    if (node.type === 'FilterExpression' && !node.relative && isRowName(node.subject) && node.expr?.type === 'Literal') {
      fieldIds.add(String(node.expr.value));
    }
    if (node.type === 'Identifier' && !node.from && !node.relative) {
      const name = String(node.value);
      if (!FORMULA_ROW_NAMES.includes(name as typeof FORMULA_ROW_NAMES[number]) && !extraNames.includes(name)) {
        throw new Error(`unknown name "${name}" (a field is written _.${name})`);
      }
    }
    if (node.type === 'FunctionCall') {
      const name = canonicalFunction(String(node.name));
      if (!name) throw new Error(`unknown function "${String(node.name)}" (available: ${FORMULA_FUNCTIONS.join(', ')})`);
      node.name = name; // the tree is the one evaluated: any spelling calls the function
    }
  }
  return {
    text,
    fieldIds: [...fieldIds],
    evaluate: (row, extra) => {
      const view = rowView(row);
      const result = expression.evalSync({ _: view, row: view, ...extra });
      if (typeof result === 'number' && !Number.isFinite(result)) throw new Error('not a number');
      return result;
    },
  };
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
