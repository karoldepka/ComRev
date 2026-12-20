'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { getSyncClient, peekSyncClient, type SyncClient } from '../../services/syncClient';
import { BOARD_CLASS_ID, BOARD_ITEM_CLASS_ID, boardColumnTitle, boardHref, cachedBoard, ensureBoardClasses, fetchBoard, healMissingBoard, peekBoard, type Board } from '../../services/boards';
import { itemHref } from '../../services/nodeAddress';
import { settings$, DEFAULT_SETTINGS } from '../../services/settings';
import { isDarkColor } from '../../services/themeColors';
import { useBehaviorSubject } from '../../hooks/useBehaviorSubject';
import { useSyncChanges } from '../../hooks/useSyncChanges';
import { useTables } from '../../hooks/useTables';
import { rowTitle } from '../tree-table/search';
import { badgesOfClasses, knownClassBadges$ } from '../tree-table/classBadges';
import SearchableSelect from '../ui/SearchableSelect';
import SyncStatus from '../SyncStatus';
import DialogCloseButton from '../ui/DialogCloseButton';
import BoardCanvas from './BoardCanvas';
import { LoadingLabel } from '../Spinner';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';

/** Whether the app looks dark now (the board draws to match). */
const looksDark = (): boolean => typeof document !== 'undefined' && isDarkColor(getComputedStyle(document.body).backgroundColor);

/** The board as soon as there is a copy (this tab's, else this device's), then the server's; offline, the copy stays. */
function useBoard(api: SyncClient | null, boardId: string): { board: Board | null; isDownloading: boolean } {
  const [board, setBoard] = useState<Board | null>(() => (api ? peekBoard(api, boardId) ?? null : null));
  const [isDownloading, setIsDownloading] = useState(true);
  useEffect(() => {
    if (!api) return;
    let active = true;
    const started = performance.now();
    const shown = peekBoard(api, boardId);
    if (shown) setBoard(shown);
    else cachedBoard(api, boardId)
      .then((copy) => { if (active && copy) setBoard((current) => current ?? copy); })
      .catch((error: unknown) => logger.warn({ error: String(error), boardId }, 'board: could not read this device’s copy'));
    void ensureBoardClasses(api).catch((error: unknown) => showProblem('Could not set up boards', error));
    fetchBoard(api, boardId)
      .then((fresh) => {
        if (!active) return;
        // The server's copy: its name, and items the copy here lacked (the drawing adds those, keeping what is on screen).
        setBoard(fresh);
        if (!fresh.board) void healMissingBoard(api, boardId).catch((error: unknown) => showProblem('Could not save the board again', error));
        logger.info({ boardId, items: fresh.items.length, ms: Math.round(performance.now() - started) }, 'board: read');
      })
      .catch((error: unknown) => logger.warn({ error: String(error), boardId }, 'board: could not read it from the server; showing this device’s copy'))
      .finally(() => { if (active) setIsDownloading(false); });
    return () => { active = false; };
  }, [api, boardId]);
  return { board, isDownloading };
}

/**
 * A whiteboard: a Board node drawn on (its items are its child nodes, so it opens as a table too). With `onClose`,
 * it is a drawing opened from a cell (BoardDialog): the page behind it shows the sync status.
 */
export default function BoardPage({ boardId, onClose }: { boardId: string; onClose?: () => void }) {
  const [api, setApi] = useState<SyncClient | null>(() => peekSyncClient() ?? null);
  useEffect(() => {
    if (api) return;
    getSyncClient().then(setApi).catch((error: unknown) => showProblem('Could not start syncing', error));
  }, [api]);
  const { board, isDownloading } = useBoard(api, boardId);
  const changes = useSyncChanges(api);
  const classBadges = useBehaviorSubject(knownClassBadges$, new Map());
  const settings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const [dark, setDark] = useState(looksDark);
  useEffect(() => setDark(looksDark()), [settings.themeId]);
  const [tables] = useTables();
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const placeRef = useRef<((tableId: string, nodeId: string | null) => void) | null>(null);
  const tableChoices = useMemo(() => tables.map((table) => ({ value: table.id, label: table.title || 'Untitled table' })), [tables]);
  const name = board?.board ? rowTitle(board.board) : 'Board';
  const itemNames = useMemo(() => new Map(board?.items.map((item) => [item.id, item.name]) ?? []), [board]);

  return (
    <div className="board-page">
      <header className="board-header">
        <h1 className="board-title">🧩 {name}</h1>
        <Link className="board-header-link" href={itemHref(BOARD_CLASS_ID, boardId)} title="Its items as nodes: rename, comment, search them">Open as table</Link>
        <SearchableSelect
          label="Place a table on the board"
          value=""
          placeholder="Place a table…"
          options={tableChoices}
          onChange={(tableId) => placeRef.current?.(tableId, null)}
        />
        <span className="board-hint">Paste a link of a node or table to place it live.</span>
        <div className="board-header-tools" ref={setToolsSlot} />
        {onClose && <Link className="board-header-link" href={boardHref(boardId)} title="This drawing on a page of its own">Open as page</Link>}
        {onClose && <DialogCloseButton onClose={onClose} />}
      </header>
      {!onClose && <SyncStatus
        api={api}
        changes={changes}
        isDownloading={isDownloading}
        tableId={BOARD_CLASS_ID}
        badgesFor={(classIds) => badgesOfClasses(classBadges, classIds)}
        names={{ node: (id) => (itemNames.has(id) ? { full_name: itemNames.get(id) || '', classes: [BOARD_ITEM_CLASS_ID] } : undefined), columnLabel: boardColumnTitle }}
      />}
      <div className="board-canvas">
        {api && board
          ? <BoardCanvas api={api} boardId={boardId} items={board.items} dark={dark} toolsSlot={toolsSlot} onReady={(place) => { placeRef.current = place; }} />
          : <div className="table-loading-state"><LoadingLabel /></div>}
      </div>
    </div>
  );
}
