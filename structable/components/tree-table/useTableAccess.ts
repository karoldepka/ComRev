'use client';

import { useMemo } from 'react';
import { toast } from 'sonner';
import { rankOf, whyNotAllowed, type Access, type AccessLevel } from '../../services/access';
import { accessOfNode, accessOfTable, accessToManage, accessToManageTable, MANAGED_LISTS, OPEN_LISTS, useAccessVersion } from '../../services/knownAccess';
import { TABLES_TABLE_ID } from '../../services/nodeScope';

export type TableAccess = {
  ofTable: Access;
  of: (rowId: string) => Access;
  /** The least they have on any of these rows. */
  ofAll: (rowIds: readonly string[]) => Access;
  /** Whether this is allowed on the table, or on all of these rows. */
  may: (needed: AccessLevel, rowIds?: readonly string[]) => boolean;
  /** The same, and says why when it is not. */
  allow: (needed: AccessLevel, rowIds?: readonly string[]) => boolean;
  /** Why these rows may not be changed that way, in words; null: they may. */
  whyNot: (needed: AccessLevel, rowIds?: readonly string[]) => string | null;
  /** Whether rows may be added under each of these (null: at the top level; none: the same). */
  mayAdd: (parentIds: readonly (string | null)[]) => boolean;
  /** The same, and says why when not. */
  allowAdding: (parentIds: readonly (string | null)[]) => boolean;
  /** What it takes to delete a row, and to move one among those at the top level. */
  toDelete: AccessLevel;
  toPlace: AccessLevel;
};

/** The least that is allowed on any of these rows (of the table: without rows), for what takes `needed`. */
function leastOf(tableId: string, rowIds?: readonly string[], needed?: AccessLevel): Access {
  const manages = needed === 'admin';
  if (!rowIds) return manages ? accessToManageTable(tableId) : accessOfTable(tableId);
  const of = manages && MANAGED_LISTS.has(tableId) ? accessToManage : accessOfNode;
  const known = rowIds.map((rowId) => of(tableId, rowId)).filter((access) => access !== undefined);
  return known.reduce<Access>((least, access) => (least === undefined || rankOf(access) < rankOf(least) ? access : least), undefined);
}

/** Says why something is not allowed; true: nothing stands against it. */
function told(reason: string | null): boolean {
  if (reason) toast.info(reason, { id: 'not-allowed' });
  return reason === null;
}

export function tableAccess(tableId: string): TableAccess {
  const whyNot: TableAccess['whyNot'] = (needed, rowIds) => whyNotAllowed(leastOf(tableId, rowIds, needed), needed);
  const ofTable = accessOfTable(tableId);
  const whyNotAdd = (parentIds: readonly (string | null)[]): string | null => {
    const under = parentIds.filter((id) => id !== null);
    const atTop = under.length < parentIds.length || parentIds.length === 0;
    return (atTop && !OPEN_LISTS.has(tableId) ? whyNotAllowed(ofTable, 'edit') : null) ?? (under.length > 0 ? whyNot('edit', under) : null);
  };
  return {
    ofTable,
    of: (rowId) => accessOfNode(tableId, rowId),
    ofAll: (rowIds) => leastOf(tableId, rowIds),
    may: (needed, rowIds) => whyNot(needed, rowIds) === null,
    allow: (needed, rowIds) => told(whyNot(needed, rowIds)),
    whyNot,
    mayAdd: (parentIds) => whyNotAdd(parentIds) === null,
    allowAdding: (parentIds) => told(whyNotAdd(parentIds)),
    toDelete: MANAGED_LISTS.has(tableId) ? 'admin' : 'edit',
    toPlace: tableId === TABLES_TABLE_ID ? 'admin' : 'edit',
  };
}

/** What whoever uses the app may do in the table shown; a new object whenever that changes. */
export function useTableAccess(tableId: string): TableAccess {
  const version = useAccessVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` stands for what the store knows
  return useMemo(() => tableAccess(tableId), [tableId, version]);
}
