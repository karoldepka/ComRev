/**
 * Validation rules for cells, set on an attribute (wherever it appears), on a row, or on all cells of a view,
 * written in a short syntax:
 *
 *   >0   >=1   <100   <=5   =done   !=0   1..10        compare (numbers, ISO dates, else text)
 *   <=today   >today-30   past   future   date          dates (`today±N` days)
 *   required   empty   unique   number   integer   email   url
 *   len<=80   contains foo   starts with A   ends with .md   in red|green|blue   /^[a-z]+$/i
 *   not <rule>                                            the opposite
 *   >0, <100   >0 and <100   <0 or >10                    combine (`,` / `and` bind tighter than `or`)
 *   value > _.forks                                       anything else: a formula (services/formula.ts) of `value` and `_` (the row)
 *   >0; Stars cannot be negative                          `;` then the message to show (help text)
 *
 * An empty cell passes every rule except `required` / `empty` (as in spreadsheets): a rule says what a filled
 * cell must look like. A broken rule never blocks or drops a value: the cell is only marked (nothing is lost).
 */

import { compileFormula } from './formula';

export type CellRow = Record<string, unknown>;

/** What a clause may look at besides the value: its row, and the values it is compared with for `unique`. */
export type RuleContext = {
  row: CellRow;
  /** All values under the same rule (the column's cells, or the row's), this one included. */
  peers?: () => unknown[];
};

/** One clause of a rule. `checksEmpty`: it also judges empty cells (others let them pass). */
type Clause = { test: (value: unknown, context: RuleContext) => boolean; checksEmpty: boolean };

export type CompiledRule =
  | {
    ok: true; source: string; message?: string; check: (value: unknown, context: RuleContext) => boolean;
    /** Some clause judges empty cells (`required`, `empty`); without one, an empty cell passes, unjudged. */
    judgesEmpty: boolean;
  }
  | { ok: false; source: string; error: string };

export function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Type rule used by gradually typed columns; values stay intact and are only marked when incompatible. */
export function columnTypeFailure(value: unknown, types: string[] | undefined): string | null {
  if (isEmptyValue(value)) return null;
  const type = types?.[0] ?? 'text';
  const numericValue = typeof value === 'number' ? (Number.isFinite(value) ? value : null)
    : typeof value === 'string' && /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value.trim()) ? Number(value) : null;
  const valid = type === 'numeric' || type === 'integer' ? numericValue !== null && (type !== 'integer' || Number.isInteger(numericValue))
    : type === 'boolean' ? typeof value === 'boolean' || value === 'true' || value === 'false'
    : type === 'rating' ? numericValue !== null && numericValue >= 0 && numericValue <= 5
    : type === 'reference' ? typeof value === 'string'
    : type === 'file' || type === 'array' ? Array.isArray(value)
    : type === 'triangular' ? Boolean(value && typeof value === 'object' && !Array.isArray(value) && Number.isFinite(Number((value as Record<string, unknown>).min)) && Number.isFinite(Number((value as Record<string, unknown>).max)))
    : true;
  return valid ? null : `Expected ${type}, got a value that does not match the attribute type`;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(textOf).join(', ');
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || isEmptyValue(value)) return null;
  const text = textOf(value);
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return null;
  return Number(text);
}

const ISO_DATE = /^\d{4}-\d{2}(-\d{2})?([T ][\d:.]+Z?)?$/;

function dateOf(value: unknown): number | null {
  const text = textOf(value);
  if (!ISO_DATE.test(text)) return null;
  const time = Date.parse(text);
  return Number.isNaN(time) ? null : time;
}

const pad = (part: number) => String(part).padStart(2, '0');

/** `today`, `today+7`, `today-30` as an ISO date (this device's calendar day); anything else as written. */
function resolveOperand(operand: string): string {
  const match = /^today\s*([+-]\s*\d+)?$/i.exec(operand);
  if (!match) return operand;
  const day = new Date();
  day.setDate(day.getDate() + Number((match[1] ?? '0').replace(/\s/g, '')));
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/**
 * -1 / 0 / 1, comparing as numbers, then as ISO dates, then as text (case-insensitive). NaN when the operand is a
 * number or a date and the value is neither (text is not "greater than 100"): every comparison but != fails.
 */
function compare(value: unknown, rawOperand: string): number {
  const operand = resolveOperand(rawOperand);
  const [a, b] = [numberOf(value), numberOf(operand)];
  if (a !== null && b !== null) return Math.sign(a - b);
  const [da, db] = [dateOf(value), dateOf(operand)];
  if (da !== null && db !== null) return Math.sign(da - db);
  if (b !== null || db !== null) return Number.NaN;
  return Math.sign(textOf(value).toLowerCase().localeCompare(operand.toLowerCase()));
}

const COMPARISONS: Record<string, (order: number) => boolean> = {
  '>=': (order) => order >= 0,
  '<=': (order) => order <= 0,
  '!=': (order) => order !== 0,
  '<>': (order) => order !== 0,
  '==': (order) => order === 0,
  '>': (order) => order > 0,
  '<': (order) => order < 0,
  '=': (order) => order === 0,
};

/** Operators longest first, so `>=` is not read as `>` followed by `=`. */
const OPERATORS = Object.keys(COMPARISONS).sort((a, b) => b.length - a.length);

function unquote(text: string): string {
  const trimmed = text.trim();
  return /^(["']).*\1$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

function filled(test: (value: unknown, context: RuleContext) => boolean): Clause {
  return { test, checksEmpty: false };
}

const uniqueKey = (value: unknown) => textOf(value).toLowerCase();
const peerCounts = new WeakMap<unknown[], Map<string, number>>();

/** How many of `peers` hold the same value (counted once per list of peers). */
function countAmong(peers: unknown[], value: unknown): number {
  let counts = peerCounts.get(peers);
  if (!counts) {
    counts = new Map();
    for (const peer of peers) {
      if (!isEmptyValue(peer)) counts.set(uniqueKey(peer), (counts.get(uniqueKey(peer)) ?? 0) + 1);
    }
    peerCounts.set(peers, counts);
  }
  return counts.get(uniqueKey(value)) ?? 0;
}

const KEYWORDS: Record<string, Clause> = {
  required: { test: (value) => !isEmptyValue(value), checksEmpty: true },
  empty: { test: isEmptyValue, checksEmpty: true },
  unique: filled((value, { peers }) => !peers || countAmong(peers(), value) <= 1),
  number: filled((value) => numberOf(value) !== null),
  integer: filled((value) => Number.isInteger(numberOf(value))),
  date: filled((value) => dateOf(value) !== null),
  past: filled((value) => dateOf(value) !== null && compare(value, 'today') < 0),
  future: filled((value) => dateOf(value) !== null && compare(value, 'today') > 0),
  email: filled((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(textOf(value))),
  url: filled((value) => /^https?:\/\/\S+$/i.test(textOf(value))),
};
KEYWORDS.int = KEYWORDS.integer;
KEYWORDS.numeric = KEYWORDS.number;

function comparisonClause(text: string, read: (value: unknown) => unknown = (value) => value): Clause | null {
  const operator = OPERATORS.find((op) => text.startsWith(op));
  if (!operator) return null;
  const operand = unquote(text.slice(operator.length));
  if (!operand) throw new Error(`"${operator}" needs a value after it, e.g. ${operator}0`);
  const holds = COMPARISONS[operator];
  return filled((value) => holds(compare(read(value), operand)));
}

const BOUND = String.raw`([+-]?[\d.]+|\d{4}-[\d-]+|today\s*[+-]?\s*\d*)`;
const RANGE = new RegExp(String.raw`^${BOUND}\s*\.\.\s*${BOUND}$`, 'i');

function rangeClause(text: string): Clause | null {
  const match = RANGE.exec(text);
  if (!match) return null;
  const [, low, high] = match;
  return filled((value) => compare(value, low.trim()) >= 0 && compare(value, high.trim()) <= 0);
}

function regexClause(text: string): Clause | null {
  const match = /^\/(.+)\/([a-z]*)$/s.exec(text);
  if (!match) return null;
  const regex = new RegExp(match[1], match[2]); // throws on a bad pattern: reported as the rule's error
  return filled((value) => regex.test(textOf(value)));
}

/** The options of an `in a|b|c` rule (lower case), e.g. to offer them as a list. */
export function ruleOptions(source: string): string[] | null {
  const rule = splitMessage(source).rule;
  const match = /^in\s+(.+)$/i.exec(rule.trim());
  return match ? unquote(match[1]).split('|').map((option) => option.trim()).filter(Boolean) : null;
}

function textClause(text: string): Clause | null {
  const match = /^(contains|starts with|ends with|in)\s+(.+)$/i.exec(text);
  if (!match) return null;
  const operand = unquote(match[2]).toLowerCase();
  const lower = (value: unknown) => textOf(value).toLowerCase();
  switch (match[1].toLowerCase()) {
    case 'contains': return filled((value) => lower(value).includes(operand));
    case 'starts with': return filled((value) => lower(value).startsWith(operand));
    case 'ends with': return filled((value) => lower(value).endsWith(operand));
    default: {
      const options = new Set(operand.split('|').map((option) => option.trim()));
      return filled((value) => options.has(lower(value)));
    }
  }
}

function lengthClause(text: string): Clause | null {
  const match = /^(length|len)\b\s*(.*)$/i.exec(text);
  if (!match) return null;
  const rest = match[2].trim();
  const clause = comparisonClause(rest, (value) => textOf(value).length) ?? lengthRange(rest);
  if (!clause) throw new Error(`"${match[1]}" needs a comparison, e.g. ${match[1]}<=80 or ${match[1]} 2..10`);
  return clause;
}

function lengthRange(text: string): Clause | null {
  const range = rangeClause(text);
  return range && filled((value, context) => range.test(textOf(value).length, context));
}

function expressionClause(text: string): Clause {
  let formula: ReturnType<typeof compileFormula>;
  try {
    formula = compileFormula(text, ['value']);
  } catch (err) {
    // A typo would otherwise mark every cell: report it in the rule editor instead.
    throw new Error(`unknown rule "${text}": ${err instanceof Error ? err.message : String(err)} (a formula can use value and _.field)`);
  }
  return filled((value, { row }) => {
    try {
      return Boolean(formula.evaluate(row, { value: numberOf(value) ?? value }));
    } catch {
      return false;
    }
  });
}

function clauseOf(raw: string): Clause {
  const text = raw.trim();
  if (!text) throw new Error('an empty part (two separators in a row?)');
  const negated = /^not\s+(.+)$/i.exec(text) ?? /^!(?!=)\s*(.+)$/.exec(text);
  if (negated) {
    const inner = clauseOf(negated[1]);
    return { test: (value, context) => !inner.test(value, context), checksEmpty: inner.checksEmpty };
  }
  return KEYWORDS[text.toLowerCase()]
    ?? comparisonClause(text)
    ?? rangeClause(text)
    ?? regexClause(text)
    ?? lengthClause(text)
    ?? textClause(text)
    ?? expressionClause(text);
}

/** Splits at a separator outside quotes and /regex/ literals. */
function splitOutside(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || (char === '/' && /^\s*$/.test(text.slice(start, i)))) {
      quote = char;
      continue;
    }
    const match = separator.exec(text.slice(i));
    if (match?.index === 0) {
      parts.push(text.slice(start, i));
      i += match[0].length - 1;
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const OR = /^(\s+or\s+|\s*\|\|\s*)/i;
const AND = /^(\s*,\s*|\s+and\s+|\s*&&\s*)/i;
const MESSAGE = /^\s*;\s*/;

/** `>0; Must be positive` → the rule and its message (the first `;` outside quotes and regexes). */
function splitMessage(source: string): { rule: string; message?: string } {
  const [rule, ...rest] = splitOutside(source, MESSAGE);
  const message = rest.join('; ').trim();
  return message ? { rule, message } : { rule };
}

function applies(clause: Clause, value: unknown, context: RuleContext): boolean {
  return (isEmptyValue(value) && !clause.checksEmpty) || clause.test(value, context);
}

const compiledCache = new Map<string, CompiledRule>();

/** Parses a rule once (cached by its text); `ok: false` carries what is wrong with it, for the rule editor. */
export function compileRule(source: string): CompiledRule {
  const cached = compiledCache.get(source);
  if (cached) return cached;
  let compiled: CompiledRule;
  try {
    const { rule, message } = splitMessage(source.trim());
    if (!rule.trim()) throw new Error('the rule is missing before ";" (the message comes after it)');
    const alternatives = splitOutside(rule.trim(), OR).map((alternative) => splitOutside(alternative, AND).map(clauseOf));
    compiled = {
      ok: true,
      source,
      message,
      check: (value, context) => alternatives.some((clauses) => clauses.every((clause) => applies(clause, value, context))),
      judgesEmpty: alternatives.some((clauses) => clauses.some((clause) => clause.checksEmpty)),
    };
  } catch (err) {
    compiled = { ok: false, source, error: err instanceof Error ? err.message : String(err) };
  }
  compiledCache.set(source, compiled);
  return compiled;
}

/**
 * Where a rule comes from: the cell's column, its row, or a node above it (or the row itself) whose rule
 * holds for everything under it (as properties inherited in an outline).
 */
/** Where a rule is set: on the attribute itself, on a row, on a row and everything under it, or on all cells. */
export type RuleScope = 'attribute' | 'row' | 'subtree' | 'all';

/** A value a rule would judge, in its context, with a name for lists ("3 of 40 cells break it: …"). */
export type RuleSample = { value: unknown; context: RuleContext; label: string };

/** The samples that break `source` (none when it does not parse). */
export function breakingSamples(source: string, samples: RuleSample[]): RuleSample[] {
  const compiled = compileRule(source);
  return compiled.ok ? samples.filter(({ value, context }) => !compiled.check(value, context)) : [];
}

/** A rule applied to a cell; `origin` names the node a subtree rule was set on. */
export type ScopedRule = { scope: RuleScope; rule: string | undefined; origin?: string; peers?: () => unknown[] };

export type RuleFailure = { scope: RuleScope; rule: string; message?: string; origin?: string };

/** The rules the value breaks; a rule that does not parse is not applied (its editor says why). */
export function ruleFailures(rules: ScopedRule[], value: unknown, row: CellRow): RuleFailure[] {
  const failures: RuleFailure[] = [];
  for (const { scope, rule, origin, peers } of rules) {
    if (!rule?.trim()) continue;
    const compiled = compileRule(rule);
    if (compiled.ok && !compiled.check(value, { row, peers })) {
      failures.push({ scope, rule: splitMessage(rule).rule.trim(), message: compiled.message, origin });
    }
  }
  return failures;
}

function failureWords({ scope, rule, message, origin }: RuleFailure): string {
  if (message) return message;
  if (scope === 'subtree') return `Breaks the rule "${rule}" of ${origin ? `"${origin}"` : 'a node above'} and everything under it`;
  if (scope === 'all') return `Breaks the rule "${rule}" set for all cells`;
  return `Breaks the ${scope} rule "${rule}"`;
}

/** Plain words for a cell's tooltip: `Breaks the attribute rule "> 0"`, or the rule's own message. */
export function describeFailures(failures: RuleFailure[]): string {
  return failures.map(failureWords).join('\n');
}
