import { useCallback, useMemo, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { CLASSES_TABLE_ID } from '../../services/hardcodedClasses';
import { SUB_ITEMS_FIELD, type NestingField } from '../../services/nesting';
import { childIdsOf } from '../../services/rowTree';
import type { SyncClient } from '../../services/syncClient';
import type { UndoHistory } from '../../services/undoHistory';
import type { DataRow, RowClass } from '../../types/table';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';
import { FULL_NAME_COL_ID, type TreeRow } from './columns';
import { allowedIn, nestingColumn, nestingOf } from './nesting';
import { rowTitle } from './search';
import { tableAccess } from './useTableAccess';

type Deps = {
  /** null: nothing here is held to the classes' rules (the columns setup). */
  api: SyncClient | null;
  classRows: DataRow[];
  setClassRows: Dispatch<SetStateAction<DataRow[]>>;
  rowClasses: RowClass[];
  rowsRef: RefObject<DataRow[]>;
  treeRows: TreeRow[];
  /** The classes a new top-level item gets here, and those a new sub-item may get (the first that fits). */
  topClassIds: readonly string[];
  childClassIds: readonly string[];
  /** Shows sub-items of these classes in this table too. */
  showChildClasses?: (classIds: string[]) => void;
  undoHistory: UndoHistory;
};

const idOf = (row: DataRow) => String(row['id'] ?? '');

/** The class rules on what may be under what (nesting.ts), as they hold in this table; and changing them. */
export function useNesting({ api, classRows, setClassRows, rowClasses, rowsRef, treeRows, topClassIds, childClassIds, showChildClasses, undoHistory }: Deps) {
  const classRowById = useMemo(() => new Map(classRows.map((row) => [idOf(row), row])), [classRows]);
  const nameOf = useCallback((classId: string): string => {
    const row = classRowById.get(classId);
    return rowClasses.find((cls) => cls.id === classId)?.name ?? (row ? rowTitle(row) : 'Unnamed class');
  }, [classRowById, rowClasses]);
  const nesting = useMemo(
    () => nestingOf(api ? classRows : [], (question) => api?.nestingBreach(question) ?? null, nameOf),
    [api, classRows, nameOf],
  );

  const rowOf = useCallback((rowId: string) => rowsRef.current.find((row) => idOf(row) === rowId), [rowsRef]);

  /** Says why something may not go where it was to go; true: nothing stands against it. */
  const told = useCallback((reason: string | null): boolean => {
    if (reason) toast.warning(reason, { id: 'nesting-rule', duration: 8_000 });
    return reason === null;
  }, []);

  /** Whether these nodes may go under these parents (null: the top level); says why not. */
  const allowUnder = useCallback((parentIds: readonly (string | null)[], children: readonly DataRow[], rows?: readonly DataRow[]): boolean => {
    if (!nesting.hasRules) return true;
    const known = (id: string) => rowOf(id) ?? rows?.find((row) => idOf(row) === id);
    return told(parentIds.reduce<string | null>((reason, id) => reason ?? (id === null ? null : nesting.whyNotUnder(known(id), children)), null));
  }, [nesting, rowOf, told]);

  /** The classes a new node under these parents (none: at the top level) gets unless chosen otherwise. */
  const newClassIds = useCallback(
    (parents: readonly DataRow[]): string[] => (parents.length === 0 ? [...topClassIds] : nesting.classUnder(parents, childClassIds)),
    [nesting, topClassIds, childClassIds],
  );

  /** By path key: why a node shown may not be where it is (it was there before the rule). */
  const misplaced = useMemo(() => {
    const reasons = new Map<string, string>();
    if (!nesting.hasRules) return reasons;
    const rowById = new Map([...rowsRef.current, ...treeRows.map(({ row }) => row)].map((row) => [idOf(row), row]));
    for (const { pathKey, parentId, row } of treeRows) {
      const reason = parentId ? nesting.whyNotUnder(rowById.get(parentId), [row]) : null;
      if (reason) reasons.set(pathKey, reason);
    }
    return reasons;
  }, [nesting, treeRows, rowsRef]);

  /** Makes the column of the classes table that shows the field, unless it is there. */
  const ensureColumn = async (client: SyncClient, field: NestingField) => {
    const columns = await client.fetchCustomColumns(CLASSES_TABLE_ID).catch(() => []);
    if (!columns.some((column) => column.id === field)) await client.createCustomColumn(CLASSES_TABLE_ID, nestingColumn(field), field);
  };

  /** Which classes a class allows under its items, or its items under: shown at once, queued, undoable. */
  const setAllowed = (classId: string, field: NestingField, classIds: string[]) => {
    if (!api) return;
    const before = allowedIn(classRowById.get(classId), field);
    const apply = (allowed: string[]) => {
      setClassRows((rows) => rows.map((row) => (idOf(row) === classId ? { ...row, [field]: allowed } : row)));
      // Queued now, whatever becomes of looking for the column.
      api.setClassNesting(classId, field, allowed).catch((error: unknown) => {
        logger.error({ error: String(error), classId, field }, 'class rules: could not save');
        showProblem('Could not save what may be under what', error);
      });
      ensureColumn(api, field)
        .catch((error: unknown) => logger.warn({ error: String(error), field }, 'class rules: could not make their column in the classes table'));
    };
    apply(classIds);
    // What may be under its items is there to be seen in its table.
    const hidden = field === SUB_ITEMS_FIELD ? classIds.filter((id) => !before.includes(id) && !childClassIds.includes(id)) : [];
    if (hidden.length > 0) showChildClasses?.([...childClassIds, ...hidden]);
    const label = `Change what may be ${field === SUB_ITEMS_FIELD ? 'under' : 'above'} ${nameOf(classId)} items`;
    undoHistory.push({ label, undo: () => apply(before), redo: () => apply(classIds) });
  };

  /** This table's own classes whose rules whoever uses the app may change, with what each says. */
  const ownClasses = topClassIds.flatMap((classId) => {
    const row = classRowById.get(classId);
    return row && tableAccess(CLASSES_TABLE_ID).may('edit', [classId]) ? [{ id: classId, name: nameOf(classId), row }] : [];
  });

  return { nesting, told, allowUnder, newClassIds, misplaced, ownClasses, setAllowed };
}

/** A node about to be made, as the rules look at it. */
export const nodeToBe = (title: string, classIds: string[]): DataRow => ({ [FULL_NAME_COL_ID]: title.trim() || 'The new node', classes: classIds });

/** Of these nodes, those not under the parent yet. */
export const arrivingUnder = (parent: DataRow | undefined, nodes: readonly DataRow[]): DataRow[] => {
  const there = new Set(childIdsOf(parent));
  return nodes.filter((node) => !there.has(idOf(node)));
};
