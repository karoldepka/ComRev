'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { nanoid } from 'nanoid';
import { toast } from 'sonner';
import TableToolbar from './TableToolbar';
import AddTableDialog, { type AddTablePayload } from './AddTableDialog';
import TreeTable from './TreeTable';
import ChatPanel from './ChatPanel';
import { getSyncClient, peekSyncClient } from '../services/syncClient';
import type { ApiTable } from '../types/table';
import type { RuleScope } from '../services/validation';
import { withViewRule } from '../services/viewRules';
import { viewSummaries, withViewSummary, type SummaryPart } from '../services/viewSummaries';
import { columnOwnerClasses } from './tree-table/newColumn';
import { localStore } from '../services/localStore';
import { FULL_NAME_COL_ID, TABLES_TABLE_PATH } from './tree-table/columns';
import logger from '../utils/logger';

type Props = { tableId: string };

/** A class's default view is named after its instances: class "Mantra" → table "Mantra Items" (renamable). */
function classDefaultViewTitle(className: string): string {
  return `${className} Items`;
}

export default function TablePage({ tableId }: Props) {
  const router = useRouter();
  // Opened again (browser Back): this tab's copy at once, refreshed below.
  const [tables, setTables] = useState<ApiTable[]>(() => peekSyncClient()?.peekTables() ?? []);
  const [showAddTable, setShowAddTable] = useState(false);
  const [searchOpenRequest, setSearchOpenRequest] = useState(0);
  const [chatOpen, setChatOpen] = useState(false);

  useEffect(() => {
    let liveShown = false;
    // Fresh page load: this device's copy of the names while the server answers.
    getSyncClient()
      .then((c) => c.cachedTables())
      .then((cached) => { if (cached && !liveShown) setTables(cached); })
      .catch((err: unknown) => logger.warn({ error: String(err) }, 'could not read the offline copy of the tables'));
    getSyncClient()
      .then((c) => c.fetchTables())
      .then((live) => { liveShown = true; setTables(live); })
      .catch((err: unknown) => toast.error(`Failed to load tables: ${err instanceof Error ? err.message : String(err)}`));
  }, []);

  const handleCreateTable = useCallback((payload: AddTablePayload) => {
    const id = payload.customId ?? nanoid();
    const { classIds, childClassIds } = payload;
    getSyncClient()
      .then(async (c) => {
        await c.createTable({ id, title: payload.title, tagline: payload.tagline, description: payload.description });
        // Once it exists: what its items and sub-items are, when chosen (else its own new class).
        if (classIds) await c.setViewClasses(id, classIds);
        if (childClassIds) await c.setViewChildClasses(id, childClassIds);
      })
      .catch((err: unknown) => toast.error(`Failed to create table: ${err instanceof Error ? err.message : String(err)}`));
    setTables((prev) => [...prev, {
      id, title: payload.title, tagline: payload.tagline, description: payload.description,
      ...(classIds ? { class_ids: classIds } : {}),
      ...(childClassIds ? { view_options: { child_class_ids: childClassIds } } : {}),
    }]);
    setShowAddTable(false);
    router.push(`/t/${id}`);
  }, [router]);

  /** This table's view: which classes its nodes may have as children (by default its own class). */
  const view = tables.find((table) => table.id === tableId);
  const summaries = useMemo(() => viewSummaries(view?.view_options), [view?.view_options]);
  const childClassIds = view?.view_options?.child_class_ids ?? view?.class_ids ?? [tableId];
  const handleChildClassIdsChange = useCallback((classIds: string[] | null) => {
    setTables((prev) => prev.map((table) => (table.id === tableId
      ? { ...table, view_options: { ...table.view_options, child_class_ids: classIds ?? undefined } }
      : table)));
    getSyncClient()
      .then((c) => c.setViewChildClasses(tableId, classIds))
      .catch((err: unknown) => logger.error({ error: String(err), tableId }, 'could not queue the child classes of the view'));
  }, [tableId]);

  /** One validation rule of this view (a column's or a row's); null removes it. Queued like any edit. */
  const handleViewRuleChange = useCallback((scope: RuleScope, targetId: string, rule: string | null) => {
    setTables((prev) => prev.map((table) => (table.id === tableId
      ? { ...table, view_options: withViewRule(table.view_options ?? {}, scope, targetId, rule) }
      : table)));
    getSyncClient()
      .then((c) => c.setViewRule(tableId, scope, targetId, rule))
      .catch((err: unknown) => {
        logger.error({ error: String(err), tableId, scope, targetId }, 'could not queue the validation rule');
        toast.error(`Could not save the validation rule: ${err instanceof Error ? err.message : String(err)}`);
      });
  }, [tableId]);

  /** One part (formula or title) of a summary of this view over its rows; null removes it. Queued like any edit. */
  const handleSummaryChange = useCallback((summaryId: string, part: SummaryPart, value: string | null) => {
    setTables((prev) => prev.map((table) => (table.id === tableId
      ? { ...table, view_options: withViewSummary(table.view_options ?? {}, summaryId, part, value) }
      : table)));
    getSyncClient()
      .then((c) => c.setViewSummary(tableId, summaryId, part, value))
      .catch((err: unknown) => {
        logger.error({ error: String(err), tableId, summaryId }, 'could not queue the summary');
        toast.error(`Could not save the summary: ${err instanceof Error ? err.message : String(err)}`);
      });
  }, [tableId]);

  /** A class's instances live in the table with the class's id; create it on first open. */
  const openClassAsTable = useCallback((classId: string, className: string) => {
    if (!tables.some((t) => t.id === classId)) {
      const title = classDefaultViewTitle(className);
      getSyncClient()
        .then((c) => c.createTable({ id: classId, title }))
        .catch((err: unknown) => toast.error(`Failed to create table for class "${className}": ${err instanceof Error ? err.message : String(err)}`));
      setTables((prev) => [...prev, { id: classId, title, tagline: null, description: null }]);
    }
    router.push(`/t/${classId}`);
  }, [router, tables]);

  const handleRenameTable = useCallback((id: string, title: string) => {
    getSyncClient()
      .then((c) => c.patchTable(id, { title }))
      .catch((err: unknown) => toast.error(`Failed to rename table: ${err instanceof Error ? err.message : String(err)}`));
    setTables((prev) => prev.map((t) => (t.id === id ? { ...t, title } : t)));
  }, []);

  const handleDeleteTable = useCallback(async (id: string) => {
    const table = tables.find((candidate) => candidate.id === id);
    if (!table || !window.confirm(`Delete table "${table.title}"? Its rows and data will remain available.`)) return;
    try {
      const client = await getSyncClient();
      await client.deleteTable(id);
      setTables((prev) => prev.filter((candidate) => candidate.id !== id));
      if (id === tableId) router.push('/');
      toast.success(`Deleted table "${table.title}"`);
    } catch (err) {
      toast.error(`Failed to delete table: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [router, tableId, tables]);

  const handleNukeUserData = useCallback(async () => {
    const client = await getSyncClient();
    await client.nukeUserData();
    toast.success('User data deleted. Reload to see an empty table.');
  }, []);

  const handleNukeDb = useCallback(async () => {
    const client = await getSyncClient();
    await client.nukeDb();
    toast.success('Database nuked. Reload to start fresh.');
  }, []);

  const currentTable = tables.find((t) => t.id === tableId);
  const chatSystemPrompt = currentTable
    ? `You are a helpful assistant for a table called "${currentTable.title ?? tableId}" in Structable, an open-source alternative to Airtable. Help the user understand, analyze, and work with their data.`
    : undefined;

  return (
    <>
      <TableToolbar
        tableId={tableId}
        tables={tables}
        onAddTable={() => setShowAddTable(true)}
        onOpenSearch={() => setSearchOpenRequest((request) => request + 1)}
        onShowAllTables={() => router.push('/')}
        onRenameTable={handleRenameTable}
        onNukeUserData={handleNukeUserData}
        onNukeDb={handleNukeDb}
        onToggleChat={() => setChatOpen((v) => !v)}
        chatOpen={chatOpen}
      />
      {showAddTable && (
        <AddTableDialog
          onConfirm={handleCreateTable}
          onClose={() => setShowAddTable(false)}
        />
      )}
      <div className="table-chat-layout">
        <div className="table-main">
          <TreeTable
            tableId={tableId}
            searchTables={tables}
            onNavigateSearchTarget={(target) => {
              const tablePath = target.tableId === 'tables' ? TABLES_TABLE_PATH : `/t/${encodeURIComponent(target.tableId)}`;
              if (target.rowId) localStore.setFilters(target.tableId, { q: target.query });
              const hash = target.rowId
                ? `#${encodeURIComponent(target.rowId)}--${encodeURIComponent(target.columnId ?? FULL_NAME_COL_ID)}`
                : `#column:${encodeURIComponent(target.columnId ?? '')}`;
              router.push(`${tablePath}${hash}`);
            }}
            searchOpenRequest={searchOpenRequest}
            onRowClick={tableId === 'tables' ? (id) => router.push(`/t/${id}`) : undefined}
            onDeleteTable={tableId === 'tables' ? handleDeleteTable : undefined}
            onOpenRowAsTable={tableId === 'classes' ? openClassAsTable : undefined}
            onOpenClass={openClassAsTable}
            childClassIds={childClassIds}
            viewClassIds={view?.class_ids ?? [tableId]}
            columnOwnerClasses={columnOwnerClasses(tables, tableId)}
            viewTitle={view?.title || (tableId === 'tables' ? 'Tables' : tableId)}
            onChildClassIdsChange={handleChildClassIdsChange}
            viewRules={view?.view_options ?? undefined}
            onViewRuleChange={view ? handleViewRuleChange : undefined}
            summaries={summaries}
            onSummaryChange={view ? handleSummaryChange : undefined}
            onOpenColumnsSetup={() => router.push(`/t/${tableId}/columns`)}
          />
        </div>
        {chatOpen && (
          <ChatPanel
            onClose={() => setChatOpen(false)}
            systemPrompt={chatSystemPrompt}
          />
        )}
      </div>
    </>
  );
}
