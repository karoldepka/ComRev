'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { newId } from '../utils/ids';
import { goTo } from '../services/goTo';
import { tablePath } from '../services/nodeAddress';
import { first, firstValueFrom } from 'rxjs';
import { toast } from 'sonner';
import TableToolbar from './TableToolbar';
import AddTableDialog, { type AddTablePayload } from './AddTableDialog';
import TreeTable from './TreeTable';
import ChatPanel from './ChatPanel';
import { getSyncClient, peekSyncClient } from '../services/syncClient';
import type { ApiTable, GoogleSheetLink } from '../types/table';
import type { ViewRuleScope } from '../services/viewRules';
import { withViewRule } from '../services/viewRules';
import { viewSummaries, withViewSummary, type SummaryPart } from '../services/viewSummaries';
import { viewColumnColors } from '../services/viewColors';
import { viewNumberFormats } from '../services/viewFormats';
import { COLUMN_OPTION_WORDS, withColumnOption, type ColumnOptionKey } from '../services/viewColumnOptions';
import { columnOwnerClasses } from './tree-table/newColumn';
import logger from '../utils/logger';
import { showProblem } from './problemToast';
import { useTableHere } from '../hooks/useTableHere';
import { rankOf } from '../services/access';
import { accessToManage, OPEN_LISTS } from '../services/knownAccess';
import { CLASSES_TABLE_ID } from '../services/hardcodedClasses';
import ClosedNotice, { DeletedNotice } from './ClosedNotice';
import SyncStatusAlone from './SyncStatusAlone';
import { useSearchNavigation } from '../hooks/useSearchNavigation';

type Props = { tableId: string };

/** A class's default view is named after its instances: class "Mantra" → table "Mantra Items" (renamable). */
function classDefaultViewTitle(className: string): string {
  return `${className} Items`;
}

export default function TablePage({ tableId }: Props) {
  const goToSearchTarget = useSearchNavigation();
  const { tables, changeTables: setTables, table: view, state, wasOpen, recheck } = useTableHere(tableId);
  const [showAddTable, setShowAddTable] = useState(false);
  const [searchOpenRequest, setSearchOpenRequest] = useState(0);
  const [chatOpen, setChatOpen] = useState(false);
  /** Shown inside another page (`?embed=1`, e.g. placed on a board): the table alone, without the app's menus. */
  const [embedded] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embed') === '1');

  const handleCreateTable = useCallback((payload: AddTablePayload) => {
    const id = payload.customId ?? newId();
    const { classIds, childClassIds } = payload;
    getSyncClient()
      .then((c) => c.createTable({
        id, title: payload.title, tagline: payload.tagline, description: payload.description, class_ids: classIds, child_class_ids: childClassIds,
      }))
      .catch((err: unknown) => showProblem('Could not create table', err));
    setTables((prev) => [...prev, {
      id, title: payload.title, tagline: payload.tagline, description: payload.description,
      ...(classIds ? { class_ids: classIds } : {}),
      ...(childClassIds ? { view_options: { child_class_ids: childClassIds } } : {}),
    }]);
    setShowAddTable(false);
    goTo(tablePath(id));
  }, [setTables]);

  /** Its settings are cells of its row in the list of tables: a class without a table has none. */
  const hasSettings = view !== undefined && !('registered' in view && !view.registered);
  /** Which classes its nodes may have as children (by default its own class). */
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
  const handleViewRuleChange = useCallback((scope: ViewRuleScope, targetId: string, rule: string | null) => {
    setTables((prev) => prev.map((table) => (table.id === tableId
      ? { ...table, view_options: withViewRule(table.view_options ?? {}, scope, targetId, rule) }
      : table)));
    getSyncClient()
      .then((c) => c.setViewRule(tableId, scope, targetId, rule))
      .catch((err: unknown) => {
        logger.error({ error: String(err), tableId, scope, targetId }, 'could not queue the validation rule');
        showProblem('Could not save the validation rule', err);
      });
  }, [tableId]);

  const columnColors = useMemo(() => viewColumnColors(view?.view_options), [view?.view_options]);
  const numberFormats = useMemo(() => viewNumberFormats(view?.view_options), [view?.view_options]);
  /** A setting of one column of this view (color rules, number format: services/viewColumnOptions.ts); null removes it. Queued like any edit. */
  const handleColumnOptionChange = useCallback((key: ColumnOptionKey, columnId: string, text: string | null) => {
    setTables((prev) => prev.map((table) => (table.id === tableId
      ? { ...table, view_options: withColumnOption(table.view_options ?? {}, key, columnId, text) }
      : table)));
    getSyncClient()
      .then((c) => c.setViewColumnOption(tableId, key, columnId, text))
      .catch((err: unknown) => {
        logger.error({ error: String(err), tableId, key, columnId }, 'could not queue the setting of the column');
        showProblem(`Could not save ${COLUMN_OPTION_WORDS[key]} of the column`, err);
      });
  }, [tableId]);

  /** The Google Sheet this table is kept in; null: in none any more. Queued like any edit. */
  const handleGoogleSheetChange = useCallback((link: GoogleSheetLink | null) => {
    setTables((prev) => prev.map((table) => (table.id === tableId
      ? { ...table, view_options: { ...table.view_options, google_sheet: link ?? undefined } }
      : table)));
    getSyncClient()
      .then((c) => c.setGoogleSheet(tableId, link))
      .catch((err: unknown) => {
        logger.error({ error: String(err), tableId }, 'could not queue the Google Sheet of the table');
        showProblem('Could not save the Google Sheet of the table', err);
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
        showProblem('Could not save the summary', err);
      });
  }, [tableId]);

  /** A class's instances live in the table with the class's id: whoever manages the class makes it on first open. */
  const openClassAsTable = useCallback((classId: string, className: string) => {
    const mayMakeTable = rankOf(accessToManage(CLASSES_TABLE_ID, classId) ?? 'none') >= rankOf('admin');
    if (mayMakeTable && !tables.some((t) => t.id === classId)) {
      const title = classDefaultViewTitle(className);
      getSyncClient()
        .then((c) => c.createTable({ id: classId, title }))
        .catch((err: unknown) => showProblem(`Could not create table for class "${className}"`, err));
      setTables((prev) => [...prev, { id: classId, title, tagline: null, description: null }]);
    }
    goTo(tablePath(classId));
  }, [setTables, tables]);

  const restoreTable = () => {
    getSyncClient()
      .then(async (client) => {
        await client.restoreRow('tables', tableId);
        await firstValueFrom(client.queueLength$.pipe(first((waiting) => waiting === 0)));
        recheck();
      })
      .catch((error: unknown) => showProblem('Could not restore the table', error));
  };

  const handleRenameTable = useCallback((id: string, title: string) => {
    getSyncClient()
      .then((c) => c.renameTable(id, title))
      .catch((err: unknown) => showProblem('Could not rename table', err));
    setTables((prev) => prev.map((t) => (t.id === id ? { ...t, title } : t)));
  }, []);

  const handleDeleteTable = useCallback((id: string) => {
    const table = tables.find((candidate) => candidate.id === id);
    if (!table || !window.confirm(`Delete table "${table.title}"? Its rows and data will remain available.`)) return false;
    getSyncClient()
      .then((client) => client.deleteTable(id))
      .catch((err: unknown) => {
        setTables((prev) => (prev.includes(table) ? prev : [...prev, table]));
        showProblem('Could not delete table', err);
      });
    setTables((prev) => prev.filter((candidate) => candidate.id !== id));
    if (id === tableId) goTo('/');
    toast.success(`Deleted table "${table.title}"`);
    return true;
  }, [setTables, tableId, tables]);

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

  const chatSystemPrompt = view
    ? `You are a helpful assistant for a table called "${view.title ?? tableId}" in Structable, an open-source alternative to Airtable. Help the user understand, analyze, and work with their data.`
    : undefined;

  return (
    <>
      {!embedded && <TableToolbar
        tableId={tableId}
        title={state === 'closed' ? 'Not available' : undefined}
        tables={tables}
        isShareable={state === 'open' && hasSettings && !OPEN_LISTS.has(tableId)}
        onAddTable={() => setShowAddTable(true)}
        onOpenSearch={() => setSearchOpenRequest((request) => request + 1)}
        onShowAllTables={() => goTo('/')}
        onRenameTable={handleRenameTable}
        onNukeUserData={handleNukeUserData}
        onNukeDb={handleNukeDb}
        onToggleChat={() => setChatOpen((v) => !v)}
        chatOpen={chatOpen}
      />}
      {showAddTable && (
        <AddTableDialog
          onConfirm={handleCreateTable}
          onClose={() => setShowAddTable(false)}
        />
      )}
      <div className="table-chat-layout">
        <div className="table-main">
          {state !== 'open' && <SyncStatusAlone tableId={tableId} />}
          {state === 'closed' && <ClosedNotice what="table" wasOpen={wasOpen} />}
          {state === 'deleted' && <DeletedNotice name={view?.title || 'This table'} onRestore={restoreTable} />}
          {state === 'open' && <TreeTable
            tableId={tableId}
            searchTables={tables}
            onNavigateSearchTarget={goToSearchTarget}
            searchOpenRequest={searchOpenRequest}
            onRowClick={tableId === 'tables' ? (id) => goTo(tablePath(id)) : undefined}
            onDeleteTable={tableId === 'tables' ? handleDeleteTable : undefined}
            onOpenRowAsTable={tableId === 'classes' ? openClassAsTable : undefined}
            onOpenClass={openClassAsTable}
            childClassIds={childClassIds}
            viewClassIds={view?.class_ids ?? [tableId]}
            columnOwnerClasses={columnOwnerClasses(tables, tableId)}
            viewTitle={view?.title || (tableId === 'tables' ? 'Tables' : tableId)}
            onChildClassIdsChange={handleChildClassIdsChange}
            googleSheet={view?.view_options?.google_sheet}
            onGoogleSheetChange={hasSettings && !OPEN_LISTS.has(tableId) ? handleGoogleSheetChange : undefined}
            viewRules={view?.view_options ?? undefined}
            onViewRuleChange={hasSettings ? handleViewRuleChange : undefined}
            columnColors={columnColors}
            numberFormats={numberFormats}
            onColumnOptionChange={hasSettings ? handleColumnOptionChange : undefined}
            summaries={summaries}
            pivots={view?.view_options?.pivots}
            onSummaryChange={hasSettings ? handleSummaryChange : undefined}
            onOpenColumnsSetup={() => goTo(`${tablePath(tableId)}/columns`)}
          />}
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
