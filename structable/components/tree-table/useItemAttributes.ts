'use client';

import { useCallback, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { toast } from 'sonner';
import type { SyncClient } from '../../services/syncClient';
import type { UndoHistory } from '../../services/undoHistory';
import { COLUMNS_SCOPE, withColumnOwner, type ApiCustomColumn, type DataRow } from '../../types/table';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';
import { classesWithSuperclasses } from './classInstances';
import { PARENT_CHILD_FIELD_ID, rowClassIds } from './columns';
import { attributeCheck, type AttributeScope } from './itemAttributes';

/** An edit of a cell whose item has no such attribute: the user is asked which class should get it. */
export type AttributeQuestion = { rowId: string; columnId: string; classIds: string[] };

type Deps = AttributeScope & {
  api: SyncClient | null;
  customColumns: ApiCustomColumn[];
  setCustomColumns: Dispatch<SetStateAction<ApiCustomColumn[]>>;
  rowsRef: RefObject<DataRow[]>;
  undoHistory: UndoHistory;
};

/** Which cells of a table are attributes of their items (by class), and giving an attribute to one more class. */
export function useItemAttributes({ api, viewId, viewClassIds, classRows, customColumns, setCustomColumns, rowsRef, undoHistory }: Deps) {
  const [question, setQuestion] = useState<AttributeQuestion | null>(null);
  const viewClassKey = viewClassIds.join('|');
  const columnById = useMemo(() => new Map(customColumns.map((column) => [column.id, column])), [customColumns]);
  const hasAttributeOf = useMemo(
    () => attributeCheck({ viewId, viewClassIds: viewClassKey.split('|'), classRows }),
    [viewId, viewClassKey, classRows],
  );
  const hasAttribute = useCallback((row: DataRow, columnId: string) => hasAttributeOf(row, columnById.get(columnId)), [hasAttributeOf, columnById]);

  /** The loaded rows by id, indexed again only when they changed. */
  const rowIndexRef = useRef<{ rows: DataRow[]; byId: Map<string, DataRow> } | null>(null);
  const rowOf = useCallback((rowId: string): DataRow | undefined => {
    if (rowIndexRef.current?.rows !== rowsRef.current) {
      rowIndexRef.current = { rows: rowsRef.current, byId: new Map(rowsRef.current.map((row) => [String(row['id'] ?? ''), row])) };
    }
    return rowIndexRef.current.byId.get(rowId);
  }, [rowsRef]);

  const lacksAttribute = useCallback((rowId: string, columnId: string): boolean => {
    const row = rowOf(rowId);
    return row !== undefined && !hasAttribute(row, columnId);
  }, [rowOf, hasAttribute]);

  /** Asks which class gets the attribute: the item's own classes first, then what they inherit from. */
  const ask = (rowId: string, columnId: string) => {
    const own = rowClassIds(rowOf(rowId) ?? {});
    setQuestion({ rowId, columnId, classIds: [...new Set([...own, ...classesWithSuperclasses(own, classRows)])] });
  };

  /**
   * Gives the attribute to a class, or takes it away: a place of the column in the column tree more or less
   * (queued; undoable). The class's nodes (and its subclasses') then have it, or show it greyed.
   */
  const setAttributeOf = (columnId: string, classId: string, given: boolean, names: { column: string; className: string }) => {
    if (!api) return;
    const last = customColumns.filter((column) => column.tree_parent_id === classId).at(-1)?.id ?? '';
    const apply = (isGiven: boolean) => {
      setCustomColumns((columns) => withColumnOwner(columns, columnId, classId, isGiven));
      const saved = isGiven
        ? api.placeRelationItem(COLUMNS_SCOPE, classId, PARENT_CHILD_FIELD_ID, columnId, last, '')
        : api.removeRelationItem(COLUMNS_SCOPE, classId, PARENT_CHILD_FIELD_ID, columnId);
      saved.catch((err: unknown) => {
        logger.error({ err, columnId, classId, given: isGiven }, 'could not change which classes have an attribute');
        showProblem(`Could not ${isGiven ? 'add' : 'remove'} the attribute "${names.column}"`, err);
        setCustomColumns((columns) => withColumnOwner(columns, columnId, classId, !isGiven));
      });
    };
    apply(given);
    const label = given ? `Add attribute "${names.column}" to ${names.className}` : `Remove attribute "${names.column}" from ${names.className}`;
    undoHistory.push({ label, undo: () => apply(!given), redo: () => apply(given) });
  };

  const giveToClass = (columnId: string, classId: string, names: { column: string; className: string }) => {
    setAttributeOf(columnId, classId, true, names);
    toast.success(`"${names.column}" is now an attribute of ${names.className}.`, { id: 'attribute-added' });
  };

  return { hasAttribute, lacksAttribute, question, ask, closeQuestion: () => setQuestion(null), giveToClass, setAttributeOf };
}
