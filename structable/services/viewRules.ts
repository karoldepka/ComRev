import type { ViewRules } from '../types/table';

/**
 * A view's validation rules travel as cells of its row in the `tables` registry, one rule per write (the
 * backend keeps them in the view's `view_options`): `row_validation__<row id>`,
 * `subtree_validation__<row id>` (the row and every node under it), `all_validation__all` (every cell).
 * An attribute's rule is not a view rule: it is a setting of the attribute itself (types/table.ts), so it
 * applies in every view. `column_validation__<column id>` is the legacy per-view form, still read.
 */

const PREFIX = { row: 'row_validation__', subtree: 'subtree_validation__', all: 'all_validation__', legacy: 'column_validation__' } as const;
const KEY: Record<keyof typeof PREFIX, keyof ViewRules> = { row: 'row_validations', subtree: 'subtree_validations', all: 'all_validations', legacy: 'column_validations' };
const SCOPES = Object.keys(PREFIX) as (keyof typeof PREFIX)[];

/** 'legacy' only clears a legacy per-view column rule once the attribute's own rule replaces it. */
export type ViewRuleScope = keyof typeof PREFIX;

export function viewRuleField(scope: ViewRuleScope, targetId: string): string {
  return `${PREFIX[scope]}${targetId}`;
}

export function parseViewRuleField(field: string): { scope: ViewRuleScope; targetId: string } | undefined {
  const scope = SCOPES.find((candidate) => field.startsWith(PREFIX[candidate]) && field.length > PREFIX[candidate].length);
  return scope && { scope, targetId: field.slice(PREFIX[scope].length) };
}

/** The rule of one row of a view, or of all its cells ('' when it has none). */
export function viewRule(rules: ViewRules | null | undefined, scope: ViewRuleScope, targetId: string): string {
  return rules?.[KEY[scope]]?.[targetId] ?? '';
}

/** The legacy per-view rule of one column ('' when none); read until the attribute's own rule replaces it. */
export function legacyColumnRule(rules: ViewRules | null | undefined, columnId: string): string {
  return rules?.column_validations?.[columnId] ?? '';
}

/** Options with one rule set, or removed when `rule` is null / blank (as the backend stores it). */
export function withViewRule<T extends ViewRules>(options: T, scope: ViewRuleScope, targetId: string, rule: string | null): T {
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
