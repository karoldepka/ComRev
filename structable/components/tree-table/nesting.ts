import { childIdsOf } from '../../services/rowTree';
import { NESTING_FIELDS, PARENTS_FIELD, SUB_ITEMS_FIELD, type NestingBreach, type NestingField, type NestingQuestion } from '../../services/nesting';
import type { DataRow } from '../../types/table';
import { classLinks } from './classInstances';
import { CLASSES_COL_ID, referenceIds, rowClassIds } from './columns';
import { rowTitle, truncateText } from './search';

/** What may be under what, by the classes of the items. */
export type Nesting = {
  /** Whether any class has a rule (without, nothing is asked). */
  hasRules: boolean;
  /** Why (the first of) these may not be under `parent`, in words; null: they may (undefined: at the top level, or not known here). */
  whyNotUnder: (parent: DataRow | undefined, children: readonly DataRow[]) => string | null;
  /** The first of the classes that an item under all of these parents may have; none: no class fits. */
  classUnder: (parents: readonly DataRow[], classIds: readonly string[]) => string[];
};

export type AskNesting = (question: NestingQuestion) => NestingBreach | null;

const idOf = (row: DataRow) => String(row['id'] ?? '');
const quoted = (row: DataRow) => `“${truncateText(rowTitle(row), 40)}”`;
/** "Task, Bug or Step". */
export const listed = (names: readonly string[], last: 'or' | 'and') => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${last} ${names.at(-1)}`);

/** What a class's row says in one of the two fields. */
export const allowedIn = (classRow: DataRow | undefined, field: NestingField): string[] => referenceIds(classRow?.[field]);

function rulesIn(classRows: DataRow[], field: NestingField): Record<string, string[]> {
  return Object.fromEntries(classRows.map((row): [string, string[]] => [idOf(row), allowedIn(row, field)]).filter(([, allowed]) => allowed.length > 0));
}

function inWords(breach: NestingBreach, parent: DataRow, child: DataRow, nameOf: (classId: string) => string): string {
  const allowed = `${listed(breach.allowed_class_ids.map(nameOf), 'or')} items`;
  const rule = `(a rule of the class ${listed(breach.of_class_ids.map(nameOf), 'and')})`;
  const isOf = (row: DataRow) => `${quoted(row)} has the class ${listed(rowClassIds(row).map(nameOf), 'and')}.`;
  return breach.field === SUB_ITEMS_FIELD
    ? `Only ${allowed} may be under ${quoted(parent)} ${rule}. ${isOf(child)}`
    : `${quoted(child)} may only be under ${allowed} ${rule}. ${isOf(parent)}`;
}

export function nestingOf(classRows: DataRow[], ask: AskNesting, nameOf: (classId: string) => string): Nesting {
  const rules = { sub_items: rulesIn(classRows, SUB_ITEMS_FIELD), parents: rulesIn(classRows, PARENTS_FIELD) };
  const hasRules = Object.keys(rules.sub_items).length + Object.keys(rules.parents).length > 0;
  const links = hasRules ? classLinks(classRows) : [];
  // A big tree has few pairs of classes: each is asked once.
  const known = new Map<string, NestingBreach | null>();
  const breach = (parentClassIds: string[], childClassIds: string[]): NestingBreach | null => {
    if (!hasRules || parentClassIds.length === 0 || childClassIds.length === 0) return null;
    const pair = `${parentClassIds.join('|')}>${childClassIds.join('|')}`;
    if (!known.has(pair)) known.set(pair, ask({ ...rules, class_links: links, parent_class_ids: parentClassIds, child_class_ids: childClassIds }));
    return known.get(pair) ?? null;
  };
  return {
    hasRules,
    whyNotUnder: (parent, children) => {
      if (!parent || !hasRules) return null;
      for (const child of children) {
        const broken = breach(rowClassIds(parent), rowClassIds(child));
        if (broken) return inWords(broken, parent, child, nameOf);
      }
      return null;
    },
    classUnder: (parents, classIds) => {
      const fits = classIds.find((classId) => parents.every((parent) => breach(rowClassIds(parent), [classId]) === null));
      return fits === undefined ? [] : [fits];
    },
  };
}

/** Why these nodes can't be put under `parent` as they are, or be under each other; null: they can. */
export function whyNotPlaced(nesting: Nesting, parent: DataRow | undefined, nodes: readonly DataRow[], rootIds: readonly string[]): string | null {
  if (!nesting.hasRules) return null;
  const byId = new Map(nodes.map((node) => [idOf(node), node]));
  const known = (ids: readonly string[]): DataRow[] => ids.flatMap((id): DataRow[] => { const node = byId.get(id); return node ? [node] : []; });
  let reason = nesting.whyNotUnder(parent, known(rootIds));
  for (const node of nodes) reason ??= nesting.whyNotUnder(node, known(childIdsOf(node)));
  return reason;
}

/**
 * Why a node may not get these classes: they don't go with its parents or its sub-items (among `rows`); null: it may.
 * A place that breaks a rule already is no reason: the change need not mend it.
 */
export function whyNotClasses(nesting: Nesting, node: DataRow, classIds: string[], rows: readonly DataRow[]): string | null {
  if (!nesting.hasRules) return null;
  const changed = { ...node, [CLASSES_COL_ID]: classIds };
  const childIds = new Set(childIdsOf(node));
  const places = rows.flatMap((row) => [
    ...(childIdsOf(row).includes(idOf(node)) ? [{ now: nesting.whyNotUnder(row, [node]), then: nesting.whyNotUnder(row, [changed]) }] : []),
    ...(childIds.has(idOf(row)) ? [{ now: nesting.whyNotUnder(node, [row]), then: nesting.whyNotUnder(changed, [row]) }] : []),
  ]);
  return places.find(({ now, then }) => now === null && then !== null)?.then ?? null;
}

/**
 * Nodes to be copied under `parent`, each with the classes it will have: its own, or those of a new node at its place
 * when it has none said (a pasted list) or comes from another table (`areFresh`).
 */
export function withClassesHere(
  nodes: DataRow[], rootIds: readonly string[], parent: DataRow | undefined, areFresh: boolean, newClassIds: (parents: DataRow[]) => string[],
): DataRow[] {
  const byId = new Map(nodes.map((node) => [idOf(node), node]));
  const classed = new Map<string, DataRow>();
  const waiting = rootIds.map((id) => ({ id, above: parent }));
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { id, above } = next;
    const node = byId.get(id);
    if (!node || classed.has(id)) continue;
    const here = !areFresh && CLASSES_COL_ID in node ? node : { ...node, [CLASSES_COL_ID]: newClassIds(above ? [above] : []) };
    classed.set(id, here);
    waiting.push(...childIdsOf(node).map((childId) => ({ id: childId, above: here })));
  }
  return nodes.map((node) => classed.get(idOf(node)) ?? node);
}

/** The column of the classes table that shows one of the two fields. */
export const nestingColumn = (field: NestingField) => ({
  ...NESTING_FIELDS[field], types: ['reference', 'array'], data_types: ['text'], ref_table_id: 'classes', ref_class_ids: [],
});
