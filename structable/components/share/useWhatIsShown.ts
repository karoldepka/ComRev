'use client';

import { useEffect, useState } from 'react';
import { PARENT_CHILD_FIELD } from '../../services/rowTree';
import { TABLES_REGISTRY } from '../../services/sharing';
import type { SyncClient } from '../../services/syncClient';
import type { DataRow } from '../../types/table';
import logger from '../../utils/logger';

/** What everyone will see once a table is open to anyone with the link. */
export type WhatIsShown = {
  nodeCount: number;
  /** Names of the columns. */
  columns: string[];
  /** Those of them whoever shares it has hidden: others see them all the same. */
  hiddenColumns: string[];
  /** Names of the tables under it, which are shared with it. */
  tablesUnder: string[];
};

const FIRST_ROW = new URLSearchParams({ page: '1', per_page: '1' });
/** More tables than anyone has. */
const ALL_TABLES = new URLSearchParams({ page: '1', per_page: '200' });

/** Read when asked for (`tableId`; null: nothing). undefined while reading; null when it can't be told (offline). */
export function useWhatIsShown(api: SyncClient, tableId: string | null): WhatIsShown | null | undefined {
  const [shown, setShown] = useState<WhatIsShown | null>();
  useEffect(() => {
    if (tableId === null) return;
    let wanted = true;
    setShown(undefined);
    readWhatIsShown(api, tableId)
      .then((read) => { if (wanted) setShown(read); })
      .catch((error: unknown) => {
        logger.warn({ error: String(error), tableId }, 'share: could not read what the table shows');
        if (wanted) setShown(null);
      });
    return () => { wanted = false; };
  }, [api, tableId]);
  return shown;
}

async function readWhatIsShown(api: SyncClient, tableId: string): Promise<WhatIsShown> {
  const [rows, columns, hidden, tables] = await Promise.all([
    api.fetchDataRows(tableId, FIRST_ROW),
    api.fetchCustomColumns(tableId),
    api.fetchHiddenColumns(),
    api.fetchDataRows(TABLES_REGISTRY, ALL_TABLES),
  ]);
  const hiddenIds = new Set(hidden.map((column) => column.column_id));
  const nameOf = (column: { id: string; title: string | null }) => column.title || column.id;
  return {
    nodeCount: rows.total,
    columns: columns.map(nameOf),
    hiddenColumns: columns.filter((column) => hiddenIds.has(column.id)).map(nameOf),
    tablesUnder: tablesUnder(tables.data, tableId).map((table) => String(table['full_name'] ?? table['title'] ?? table.id)),
  };
}

/** The tables below one in the tree of tables, each once (a table may stand under several, and in circles). */
export function tablesUnder(tables: readonly DataRow[], tableId: string): DataRow[] {
  const byId = new Map(tables.map((table) => [String(table.id), table]));
  const childIds = (id: string) => (byId.get(id)?.[PARENT_CHILD_FIELD] as string[] | null | undefined) ?? [];
  const found = new Set<string>();
  const waiting = [...childIds(tableId)];
  for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
    if (id === tableId || found.has(id)) continue;
    found.add(id);
    waiting.push(...childIds(id));
  }
  return [...found].map((id) => byId.get(id)).filter((table) => table !== undefined);
}
