import { useCallback, useMemo } from 'react';
import type { DataRow, ViewRules } from '../../types/table';
import { columnTypeFailure, describeFailures, ruleFailures, type RuleFailure, type RuleSample, type RuleScope, type ScopedRule } from '../../services/validation';
import { legacyColumnRule, viewRule } from '../../services/viewRules';
import { plainText } from '../../utils/richText';
import { rowVal } from '../../utils/rowVal';
import { CLASSES_COL_ID, FULL_NAME_COL_ID, ID_COL_ID, PARENT_CHILD_FIELD_ID, type Column, type TreeRow } from './columns';

/** Columns a row's rule skips: the node's name and structure, not values the row's rule is about. */
const ROW_RULE_SKIPS = new Set([FULL_NAME_COL_ID, CLASSES_COL_ID, ID_COL_ID, PARENT_CHILD_FIELD_ID]);

export type ComputedValues = Map<string, (row: DataRow) => unknown>;
type RuleRow = Pick<TreeRow, 'row' | 'rowId' | 'pathKey'>;

/** Columns a row's rule judges (the ones it does not skip). */
export function judgedByRowRule(col: Column): boolean {
  return !ROW_RULE_SKIPS.has(col.id);
}

/** What a cell shows (a computed column's result), as plain text when it is formatted. */
export function cellRuleValue(row: DataRow, col: Column, computed: ComputedValues): unknown {
  const compute = computed.get(col.id);
  let value: unknown;
  try {
    value = compute ? compute(row) : rowVal(row, col.id, col.sourcePath);
  } catch {
    return undefined; // the cell shows #ERR already
  }
  return typeof value === 'string' ? plainText(value) : value;
}

/** The node itself, then the nodes above it (a displayed row's path: ancestor ids and its own, by "/"). */
const selfAndAncestors = (pathKey: string) => pathKey.split('/').reverse();

/** The rule a required attribute adds: its cells must not be empty (where the node has the attribute at all). */
export function requiredRule(col: Column): string {
  return `required; ${col.label} is required: give it a value`;
}

/** Lazily built, per render: one list per column / row, so `unique` counts each list once. */
function usePeers(treeRows: RuleRow[], columns: Column[], computed: ComputedValues) {
  return useMemo(() => {
    const byColumn = new Map<string, unknown[]>();
    const byRow = new Map<string, unknown[]>();
    return {
      ofColumn: (col: Column) => () => {
        let values = byColumn.get(col.id);
        if (!values) byColumn.set(col.id, values = treeRows.map(({ row }) => cellRuleValue(row, col, computed)));
        return values;
      },
      ofRow: (ruleRow: RuleRow) => () => {
        let values = byRow.get(ruleRow.rowId);
        if (!values) byRow.set(ruleRow.rowId, values = columns.filter(judgedByRowRule).map((col) => cellRuleValue(ruleRow.row, col, computed)));
        return values;
      },
    };
  }, [columns, computed, treeRows]);
}

/**
 * Validation applied to a view's cells, all through here: a cell answers to its attribute's type, to its attribute
 * being required, to its attribute's own rule (set on the attribute, so the same in every view; a legacy per-view
 * column rule is read until then), to the rule for all cells, to its row's rule, and to the subtree rules of its
 * row and every node above it (outline-style inheritance). A greyed cell (not an attribute of the node's classes)
 * answers to none of them.
 */
export function useCellRules(
  rules: ViewRules | undefined,
  computed: ComputedValues,
  treeRows: RuleRow[],
  columns: Column[],
  titleOf: (rowId: string) => string,
  /** Whether the node has the column's attribute (a greyed cell of another class's attribute is never required). */
  hasAttribute: (row: DataRow, columnId: string) => boolean = () => true,
) {
  const hasRules = useMemo(
    () => columns.some((col) => col.required || col.validation)
      || [rules?.column_validations, rules?.all_validations, rules?.row_validations, rules?.subtree_validations]
        .some((map) => Object.keys(map ?? {}).length > 0),
    [rules, columns],
  );
  const peers = usePeers(treeRows, columns, computed);

  const rulesOf = useCallback((ruleRow: RuleRow, col: Column): ScopedRule[] => {
    const scoped: ScopedRule[] = [
      { scope: 'attribute', rule: col.validation ?? legacyColumnRule(rules, col.id), peers: peers.ofColumn(col) },
    ];
    if (col.required) scoped.push({ scope: 'attribute', rule: requiredRule(col) });
    if (!judgedByRowRule(col)) return scoped;
    scoped.push({ scope: 'all', rule: viewRule(rules, 'all', 'all'), peers: peers.ofRow(ruleRow) });
    scoped.push({ scope: 'row', rule: viewRule(rules, 'row', ruleRow.rowId), peers: peers.ofRow(ruleRow) });
    for (const nodeId of selfAndAncestors(ruleRow.pathKey)) {
      const rule = viewRule(rules, 'subtree', nodeId);
      if (rule) scoped.push({ scope: 'subtree', rule, origin: titleOf(nodeId), peers: peers.ofRow(ruleRow) });
    }
    return scoped;
  }, [peers, rules, titleOf, hasAttribute]);

  const failuresOf = useCallback((ruleRow: RuleRow, col: Column): RuleFailure[] => {
    // A greyed cell is not an attribute of this node: no type, required or custom rule judges it.
    if (!hasAttribute(ruleRow.row, col.matrix?.columnId ?? col.id)) return [];
    const value = cellRuleValue(ruleRow.row, col, computed);
    const typeError = columnTypeFailure(value, col.dataTypes);
    const typeFailure: RuleFailure[] = typeError ? [{ scope: 'attribute', rule: '', message: typeError }] : [];
    if (!hasRules) return typeFailure;
    const scoped = rulesOf(ruleRow, col);
    if (!scoped.some(({ rule }) => rule)) return typeFailure;
    return [...ruleFailures(scoped, value, ruleRow.row), ...typeFailure];
  }, [computed, hasRules, rulesOf, hasAttribute]);

  /** Tooltip of a cell breaking rules (undefined when it breaks none). */
  const failureTitle = useCallback((ruleRow: RuleRow, col: Column): string | undefined => {
    const failures = failuresOf(ruleRow, col);
    return failures.length ? describeFailures(failures) : undefined;
  }, [failuresOf]);

  /** What a rule of this scope on `targetId` (a column or a node) would judge, for the rule editor's preview. */
  const samplesFor = useCallback((scope: RuleScope, targetId: string): RuleSample[] => {
    if (scope === 'all') {
      const judged = columns.filter(judgedByRowRule);
      return treeRows.flatMap((ruleRow) => judged.map((col) => ({
        value: cellRuleValue(ruleRow.row, col, computed),
        context: { row: ruleRow.row, peers: peers.ofRow(ruleRow) },
        label: `${titleOf(ruleRow.rowId)} · ${col.label}`,
      })));
    }
    if (scope === 'attribute') {
      const col = columns.find((candidate) => candidate.id === targetId);
      if (!col) return [];
      const ofColumn = peers.ofColumn(col);
      return treeRows.map(({ row }) => ({ value: cellRuleValue(row, col, computed), context: { row, peers: ofColumn }, label: titleOf(String(row['id'] ?? '')) }));
    }
    const judged = columns.filter(judgedByRowRule);
    const reached = treeRows.filter((ruleRow) => (scope === 'row'
      ? ruleRow.rowId === targetId
      : selfAndAncestors(ruleRow.pathKey).includes(targetId)));
    return reached.flatMap((ruleRow) => judged.map((col) => ({
      value: cellRuleValue(ruleRow.row, col, computed),
      context: { row: ruleRow.row, peers: peers.ofRow(ruleRow) },
      label: scope === 'row' ? col.label : `${titleOf(ruleRow.rowId)} · ${col.label}`,
    })));
  }, [columns, computed, peers, titleOf, treeRows]);

  return { failuresOf, failureTitle, hasRules, samplesFor };
}
