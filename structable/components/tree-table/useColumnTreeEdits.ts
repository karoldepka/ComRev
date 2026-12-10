'use client';

import type { Dispatch, SetStateAction } from 'react';
import { toast } from 'sonner';
import type { SyncClient } from '../../services/syncClient';
import type { ApiCustomColumn } from '../../types/table';
import logger from '../../utils/logger';
import { columnTreeMove, isGroupColumn, withColumnMoved } from './columns';
import { errMsg } from './dom';

type Deps = {
  api: SyncClient | null;
  /** The view whose columns these are. */
  tableId: string;
  customColumns: ApiCustomColumn[];
  setCustomColumns: Dispatch<SetStateAction<ApiCustomColumn[]>>;
  /** Columns as named on screen: '"Stars"', '"A" and "B"'. */
  columnNames: (ids: string[]) => string;
  /** A column's name as shown (groups included). */
  columnLabel: (columnId: string) => string;
  recordChange: (description: string) => void;
};

/**
 * Changes to the column tree (docs/columns-as-nodes.md): a column into / out of a group, its place among its
 * siblings, a group's name. Shown at once; saved for everyone through the device queue (works offline).
 */
export function useColumnTreeEdits({ api, tableId, customColumns, setCustomColumns, columnNames, columnLabel, recordChange }: Deps) {
  /** The column is a group saved with the table (made as one, or holding columns): a drop puts columns into it. */
  const isSavedGroup = (columnId: string) => {
    const column = customColumns.find((candidate) => candidate.id === columnId);
    return Boolean(column && isGroupColumn(column, customColumns));
  };

  /**
   * Puts stored column `columnId` into group `groupId` (null: out of any group), right after `afterId` (if gone:
   * before `beforeId`), for everyone: one move of the column tree, queued like every change. A column whose
   * place in the tree is not known yet is placed through the server.
   */
  const placeColumnInTree = (viewId: string, columns: readonly ApiCustomColumn[], columnId: string, groupId: string | null, afterId: string, beforeId: string): Promise<unknown> => {
    if (!api) return Promise.resolve();
    const move = columnTreeMove(columns, columnId, groupId);
    if (move) return api.moveColumn(columnId, move.from, move.to, afterId, beforeId);
    logger.warn({ columnId, viewId }, 'column tree: the column has no known place yet; placing it through the server');
    return api.patchColumn(viewId, columnId, { parent_ids: groupId ? [groupId] : [], position_after: afterId, position_before: beforeId });
  };

  /** Columns `childIds` into the new group `groupId`, in that order (queued after the group's creation). */
  const moveColumnsIntoNewGroup = (viewId: string, columns: readonly ApiCustomColumn[], groupId: string, childIds: readonly string[]) =>
    childIds.reduce<Promise<unknown>>(
      (previous, childId, index) => previous.then(() => placeColumnInTree(viewId, columns, childId, groupId, childIds[index - 1] ?? '', '')),
      Promise.resolve(),
    );

  /** Header dropped on a saved group: the column joins that group (last in it), shown at once. */
  const moveColumnIntoGroup = (columnId: string, groupId: string) => {
    const column = customColumns.find((candidate) => candidate.id === columnId);
    const refusal = !column
      ? `${columnNames([columnId])} is built in, so it cannot go into a group.`
      : isGroupColumn(column, customColumns) ? 'A group cannot go into another group.' : null;
    if (!column || refusal) {
      toast.info(refusal ?? '', { id: 'column-into-group' });
      return;
    }
    if (column.parent_ids?.at(-1) === groupId) return;
    const groupLabel = columnLabel(groupId);
    const before = customColumns;
    const lastInGroup = before.filter((candidate) => candidate.parent_ids?.at(-1) === groupId && candidate.id !== columnId).at(-1)?.id ?? '';
    setCustomColumns((prev) => withColumnMoved(prev, columnId, groupId, groupId));
    recordChange(`Move ${columnNames([columnId])} into group "${groupLabel}"`);
    placeColumnInTree(tableId, before, columnId, groupId, lastInGroup, '').catch((err: unknown) => {
      logger.error({ err, columnId, groupId }, 'could not move a column into a group');
      toast.error(`Could not move ${columnNames([columnId])} into "${groupLabel}": ${errMsg(err)}`);
      setCustomColumns((prev) => prev.map((candidate) => (candidate.id === columnId ? before.find((old) => old.id === columnId) ?? candidate : candidate)));
    });
  };

  /**
   * A stored column dragged before a stored sibling (same group, or both at the top): that order is saved in the
   * column tree for everyone (new devices open with it); this device's own column order shows it at once.
   */
  const saveColumnPlaceBefore = (columnId: string, beforeId: string) => {
    const column = customColumns.find((candidate) => candidate.id === columnId);
    const sibling = customColumns.find((candidate) => candidate.id === beforeId);
    const groupId = column?.parent_ids?.at(-1) ?? null;
    if (!column || !sibling || groupId !== (sibling.parent_ids?.at(-1) ?? null)) return;
    placeColumnInTree(tableId, customColumns, columnId, groupId, '', beforeId).catch((err: unknown) => {
      logger.error({ err, columnId, beforeId, tableId }, 'could not save the order of a column');
      toast.error(`Could not save the new place of ${columnNames([columnId])}: ${errMsg(err)}`);
    });
  };

  /** A group column's header renamed in place (double-click its name): its Full Name, for everyone. */
  const renameGroupColumn = (columnId: string, title: string) => {
    if (!api) return;
    const before = customColumns.find((candidate) => candidate.id === columnId)?.title ?? null;
    const setTitle = (value: string | null) => setCustomColumns((prev) => prev.map((candidate) => (candidate.id === columnId ? { ...candidate, title: value } : candidate)));
    setTitle(title);
    recordChange(`Rename group "${before ?? columnId}" to "${title}"`);
    api.patchColumn(tableId, columnId, { title })
      .then((saved) => setCustomColumns((prev) => prev.map((candidate) => (candidate.id === saved.id ? saved : candidate))))
      .catch((err: unknown) => {
        logger.error({ err, columnId, title }, 'could not rename a group column');
        toast.error(`Could not rename the group "${before ?? columnId}": ${errMsg(err)}`);
        setTitle(before);
      });
  };

  return { isSavedGroup, placeColumnInTree, moveColumnsIntoNewGroup, moveColumnIntoGroup, saveColumnPlaceBefore, renameGroupColumn };
}
