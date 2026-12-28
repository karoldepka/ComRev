'use client';

import { useRef } from 'react';
import { toast } from 'sonner';
import type { SyncClient } from '../../services/syncClient';
import type { UndoHistory } from '../../services/undoHistory';
import { COLUMN_SETTING_FIELDS, COLUMNS_SCOPE, withColumnSetting, type ApiCustomColumn, type ColumnSetting } from '../../types/table';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';
import {
  childrenToTake, deletionSteps, placedColumn, placeOfColumn, withColumnAt, withoutColumns, withPlacedColumn, type ColumnPlace, type PlacedColumn,
} from '../../services/columnPlaces';
import { columnTreeOwner, intoGroupRefusal, isGroupColumn, PARENT_CHILD_FIELD_ID } from './columns';
import { columnCreateBody } from './newColumn';

export type ColumnChange = [ColumnSetting, unknown];

type Deps = {
  api: SyncClient | null;
  /** The view whose columns these are. */
  viewId: string;
  /** The view's columns as they are now, and changing what is shown of them. */
  columnsNow: () => ApiCustomColumn[];
  show: (update: (columns: ApiCustomColumn[]) => ApiCustomColumn[]) => void;
  /** A new column's place in this device's own order. */
  insertColumnAfter: (columnId: string, afterId: string | null) => void;
  /** A change could not be queued: what is shown is read again. */
  readAgain: () => void;
  /** Columns as named on screen: '"Stars"', '"A" and "B"'. */
  columnNames: (ids: string[]) => string;
  undoHistory: UndoHistory;
};

/** Settings that a column is not made with: sent after it. */
const LATER_SETTINGS: ColumnSetting[] = ['required', 'validation', 'source_path'];

/** What a column is directly under: first what this view shows it under, then other classes it belongs to as well. */
const ownersOf = (column: ApiCustomColumn, viewId: string): [string, ...string[]] => {
  const first = column.tree_parent_id ?? viewId;
  const inGroup = (column.parent_ids?.length ?? 0) > 0;
  return [first, ...(inGroup ? [] : (column.owner_ids ?? []).filter((id) => id !== first))];
};

/**
 * Changes to a view's columns (docs/columns-as-nodes.md): making, deleting, their settings, their place in the column
 * tree. Shown at once, saved for everyone through the device queue (works offline), and undoable: an undo is a new edit.
 */
export function useColumnEdits(deps: Deps) {
  // Undo steps outlive the render that recorded them.
  const latest = useRef(deps);
  latest.current = deps;
  const { columnsNow, columnNames, undoHistory } = deps;
  /** Columns deleted here and not made again (their fading out may still be under way). */
  const deleted = useRef(new Set<string>());

  /**
   * `changes`: every call made at once, in order, which puts them all on this device's queue. Waiting for one before the
   * next would wait for the server: closing the page meanwhile (offline: for long) would lose the rest.
   */
  const send = (what: string, changes: (api: SyncClient) => Promise<unknown>[]) => {
    const { api } = latest.current;
    if (!api) return;
    Promise.all(changes(api)).catch((error: unknown) => {
      logger.error({ error: String(error), viewId: latest.current.viewId }, `columns: could not ${what}`);
      showProblem(`Could not ${what}`, error);
      latest.current.readAgain();
    });
  };

  const makeNow = (placed: PlacedColumn) => {
    const { column, place } = placed;
    const childIds = childrenToTake(latest.current.columnsNow(), placed);
    deleted.current.delete(column.id);
    latest.current.show((columns) => withPlacedColumn(columns, placed));
    const { viewId } = latest.current;
    const moreOwnerIds = place.groupId ? [] : ownersOf(column, viewId).slice(1);
    const firstOwnerId = place.groupId ? column.owner_ids?.[0] ?? viewId : place.treeParentId ?? viewId;
    const at = { position_after: place.afterId || null, position_before: place.beforeId || null };
    const settings = LATER_SETTINGS.map((setting) => [setting, column[COLUMN_SETTING_FIELDS[setting]]] as const)
      .filter(([, value]) => (Array.isArray(value) ? value.length > 0 : value));
    const fromOf = (childId: string) => placed.children.find((child) => child.id === childId)?.from ?? '';
    send(`create column "${column.title ?? column.id}"`, (api) => [
      api.createCustomColumn(firstOwnerId, { ...columnCreateBody(column), ...at, view_id: viewId }, column.id),
      ...settings.map(([setting, value]) => api.setColumnSetting(column.id, setting, value, viewId)),
      ...moreOwnerIds.map((ownerId) => api.placeRelationItem(COLUMNS_SCOPE, ownerId, PARENT_CHILD_FIELD_ID, column.id, '', '')),
      ...childIds.map((childId, index) => api.moveColumn(childId, fromOf(childId), column.id, childIds[index - 1] ?? '', '')),
    ]);
  };

  const deleteNow = (columnIds: string[], afterFading: (hide: () => void) => void = (hide) => hide()) => {
    columnIds.forEach((id) => deleted.current.add(id));
    const names = latest.current.columnNames(columnIds);
    const { viewId } = latest.current;
    const steps = deletionSteps(latest.current.columnsNow(), columnIds);
    send(`delete ${names}`, (api) => steps.flatMap(({ group, movesOut }) => {
      const [treeParentId, ...moreOwnerIds] = ownersOf(group, viewId);
      return [
        ...movesOut.flatMap(({ id, afterId }) => [
          ...moreOwnerIds.map((ownerId) => api.placeRelationItem(COLUMNS_SCOPE, ownerId, PARENT_CHILD_FIELD_ID, id, afterId, '')),
          api.moveColumn(id, group.id, treeParentId, afterId, ''),
        ]),
        api.deleteCustomColumn(group.id, viewId),
      ];
    }));
    afterFading(() => latest.current.show((columns) => withoutColumns(columns, columnIds.filter((id) => deleted.current.has(id)))));
  };

  const placeNow = (columnId: string, place: ColumnPlace) => {
    const from = latest.current.columnsNow().find((column) => column.id === columnId)?.tree_parent_id ?? '';
    latest.current.show((columns) => withColumnAt(columns, columnId, place));
    const to = place.groupId ?? place.treeParentId ?? latest.current.viewId;
    send(`move ${latest.current.columnNames([columnId])}`, (api) => [api.moveColumn(columnId, from, to, place.afterId, place.beforeId)]);
  };

  const changeNow = (columnId: string, changes: readonly ColumnChange[]) => {
    latest.current.show((columns) => columns.map((column) => (column.id === columnId
      ? changes.reduce((changed, [setting, value]) => withColumnSetting(changed, setting, value), column) : column)));
    const { viewId } = latest.current;
    send(`change ${latest.current.columnNames([columnId])}`, (api) => changes.map(([setting, value]) => api.setColumnSetting(columnId, setting, value, viewId)));
  };

  /** A new column after `afterId` on this device (null: last); a group: with these columns moved into it. */
  const add = (column: ApiCustomColumn, afterId: string | null, childIds: readonly string[] = []) => {
    const columns = columnsNow();
    const formerPlaces = childIds.flatMap((id) => { const place = placeOfColumn(columns, id); return place ? [{ id, place }] : []; });
    const placed: PlacedColumn = {
      column,
      place: { treeParentId: column.tree_parent_id ?? null, groupId: column.parent_ids?.at(-1) ?? null, afterId: afterId ?? '', beforeId: '' },
      children: formerPlaces.map(({ id, place }) => ({ id, from: place.treeParentId })),
    };
    latest.current.insertColumnAfter(column.id, afterId);
    makeNow(placed);
    undoHistory.push({
      label: childIds.length > 0 ? `Group ${columnNames([...childIds])}` : `Add column "${column.title || column.id}"`,
      undo: () => {
        // The last one first: each finds the neighbour that it was before.
        [...formerPlaces].reverse().forEach(({ id, place }) => placeNow(id, place));
        deleteNow([column.id]);
      },
      redo: () => makeNow(placed),
    });
  };

  /** Deletes columns; `afterFading` hides them when their fading out is done. What a deleted group held stays. */
  const remove = (columnIds: string[], afterFading?: (hide: () => void) => void, words = { action: 'Delete', done: 'Deleted' }) => {
    const names = columnNames(columnIds);
    // Taken out one after another, so that each knows its place among those still there.
    const placed: PlacedColumn[] = [];
    columnIds.reduce((columns, id) => {
      const one = placedColumn(columns, id);
      if (one) placed.push(one);
      return withoutColumns(columns, [id]);
    }, columnsNow());
    if (placed.length === 0) return;
    deleteNow(columnIds, afterFading);
    const step = { label: `${words.action} ${names}`, undo: () => [...placed].reverse().forEach(makeNow), redo: () => deleteNow(columnIds) };
    undoHistory.push(step);
    toast(`${words.done} ${names}`, {
      id: 'columns-deleted', duration: 10_000,
      action: { label: 'Undo', onClick: () => { undoHistory.forget(step); step.undo(); } },
    });
  };

  /** Takes a group column away; the columns in it stay where it was. */
  const ungroup = (groupId: string) => remove([groupId], undefined, { action: 'Ungroup', done: 'Ungrouped' });

  /** Settings of a column (each a cell of the column node). */
  const change = (columnId: string, changes: readonly ColumnChange[], label = `Change ${columnNames([columnId])}`) => {
    const column = columnsNow().find((candidate) => candidate.id === columnId);
    if (!column || changes.length === 0) return;
    const before = changes.map(([setting]): ColumnChange => [setting, column[COLUMN_SETTING_FIELDS[setting]] ?? null]);
    changeNow(columnId, changes);
    undoHistory.push({ label, undo: () => changeNow(columnId, before), redo: () => changeNow(columnId, changes) });
  };

  /** A stored column into `groupId` (null: out of any group), right after `afterId` (none: before `beforeId`). */
  const place = (columnId: string, groupId: string | null, afterId: string, beforeId: string) => {
    const columns = columnsNow();
    const before = placeOfColumn(columns, columnId);
    if (!before) return;
    const after: ColumnPlace = { treeParentId: groupId ?? columnTreeOwner(columns, columnId), groupId, afterId, beforeId };
    placeNow(columnId, after);
    undoHistory.push({ label: `Move ${columnNames([columnId])}`, undo: () => placeNow(columnId, before), redo: () => placeNow(columnId, after) });
  };

  /** The column is a group saved with the table (made as one, or holding columns): a drop puts columns into it. */
  const isSavedGroup = (columnId: string) => {
    const columns = columnsNow();
    const column = columns.find((candidate) => candidate.id === columnId);
    return Boolean(column && isGroupColumn(column, columns));
  };

  /** Header dropped on a saved group: the column (or group) joins that group (last in it). */
  const moveIntoGroup = (columnId: string, groupId: string) => {
    const columns = columnsNow();
    const column = columns.find((candidate) => candidate.id === columnId);
    const refusal = column ? intoGroupRefusal(columns, columnId, groupId) : `${columnNames([columnId])} is built in, so it cannot go into a group.`;
    if (refusal) toast.info(refusal, { id: 'column-into-group' });
    if (!column || refusal || column.parent_ids?.at(-1) === groupId) return;
    place(columnId, groupId, columns.filter((candidate) => candidate.parent_ids?.at(-1) === groupId).at(-1)?.id ?? '', '');
  };

  /**
   * A stored column dragged before a stored sibling (same group, or both at the top): that order is saved in the
   * column tree for everyone (new devices open with it); this device's own column order shows it at once.
   */
  const placeBefore = (columnId: string, beforeId: string) => {
    const columns = columnsNow();
    const groupOf = (id: string) => { const column = columns.find((candidate) => candidate.id === id); return column && (column.parent_ids?.at(-1) ?? null); };
    const groupId = groupOf(columnId);
    if (groupId !== undefined && groupId === groupOf(beforeId)) place(columnId, groupId, '', beforeId);
  };

  return { add, remove, ungroup, change, place, isSavedGroup, moveIntoGroup, placeBefore, showAgain: () => latest.current.show((columns) => columns) };
}
