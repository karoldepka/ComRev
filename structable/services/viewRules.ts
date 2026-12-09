import type { ViewRules } from '../types/table';
import type { RuleScope } from './validation';

/**
 * A view's validation rules travel as cells of its row in the `tables` registry, one rule per write (the
 * backend keeps them in the view's `view_options`): `column_validation__<column id>`, `row_validation__<row id>`,
 * `subtree_validation__<row id>` (the row and every node under it).
 */

const PREFIX: Record<RuleScope, string> = { column: 'column_validation__', row: 'row_validation__', subtree: 'subtree_validation__' };
const KEY: Record<RuleScope, keyof ViewRules> = { column: 'column_validations', row: 'row_validations', subtree: 'subtree_validations' };
const SCOPES = Object.keys(PREFIX) as RuleScope[];

export function viewRuleField(scope: RuleScope, targetId: string): string {
  return `${PREFIX[scope]}${targetId}`;
}

export function parseViewRuleField(field: string): { scope: RuleScope; targetId: string } | undefined {
  const scope = SCOPES.find((candidate) => field.startsWith(PREFIX[candidate]) && field.length > PREFIX[candidate].length);
  return scope && { scope, targetId: field.slice(PREFIX[scope].length) };
}

/** The rule of one column or row of a view ('' when it has none). */
export function viewRule(rules: ViewRules | null | undefined, scope: RuleScope, targetId: string): string {
  return rules?.[KEY[scope]]?.[targetId] ?? '';
}

/** Options with one rule set, or removed when `rule` is null / blank (as the backend stores it). */
export function withViewRule<T extends ViewRules>(options: T, scope: RuleScope, targetId: string, rule: string | null): T {
  const { [targetId]: _previous, ...rest } = options[KEY[scope]] ?? {};
  const rules = rule?.trim() ? { ...rest, [targetId]: rule } : rest;
  return { ...options, [KEY[scope]]: rules };
}

/** The row menu's entry: the node's rule shown, when it has one ("Validation rule (>0, under it too)…"). */
export function nodeRuleLabel(rules: ViewRules | null | undefined, rowId: string): string {
  const own = viewRule(rules, 'row', rowId);
  const subtree = viewRule(rules, 'subtree', rowId);
  if (subtree) return `Validation rule (${subtree}, under it too)…`;
  return own ? `Validation rule (${own})…` : 'Validation rule…';
}

/** The node has a rule of its own (for itself or everything under it). */
export function nodeHasRule(rules: ViewRules | null | undefined, rowId: string): boolean {
  return Boolean(viewRule(rules, 'row', rowId) || viewRule(rules, 'subtree', rowId));
}
