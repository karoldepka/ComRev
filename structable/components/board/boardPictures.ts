import { Subject } from 'rxjs';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { cachedBoard, fetchBoard, peekBoard, type Board } from '../../services/boards';
import { getSyncClient, type ServerEvent, type SyncClient } from '../../services/syncClient';
import { isDarkColor } from '../../services/themeColors';
import logger from '../../utils/logger';
import { elementOfItem } from './boardElements';
import { pictureFilesOf } from './boardImages';

/**
 * Pictures of boards (what is drawn on them, as SVG), for drawings shown in cells. Drawn from this tab's or this
 * device's copy at once, then from the server's; drawn again a moment after the board changes (here or elsewhere).
 */

/** A board's picture: an SVG address, or null when nothing is drawn on it (yet). */
export type BoardPicture = string | null;

/** Changes of a board come in bursts (a drag stores many): its picture is drawn again once they pause. */
const REDRAW_AFTER_MS = 800;

const pictures = new Map<string, Promise<BoardPicture>>();
/** Each drawn board's own id and its items' ids: which board an event is about. */
const nodesOfBoard = new Map<string, Set<string>>();
const redrawTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** A board whose picture was drawn again (shown pictures of it are replaced). */
export const boardPictureChanged$ = new Subject<string>();

/** The picture of a board, drawn once and kept until the board changes. */
export function boardPicture(boardId: string): Promise<BoardPicture> {
  let picture = pictures.get(boardId);
  if (!picture) {
    picture = drawBoard(boardId);
    pictures.set(boardId, picture);
  }
  return picture;
}

/** Draws the board's picture again soon (it changed, e.g. drawn on in the dialog just closed). */
export function redrawBoardPicture(boardId: string): void {
  const waiting = redrawTimers.get(boardId);
  if (waiting) clearTimeout(waiting);
  redrawTimers.set(boardId, setTimeout(() => {
    redrawTimers.delete(boardId);
    pictures.delete(boardId);
    boardPictureChanged$.next(boardId);
  }, REDRAW_AFTER_MS));
}

let watchedClient: SyncClient | null = null;

/** Others' and this page's stored changes of drawn boards: their pictures are drawn again. */
function watchBoards(api: SyncClient): void {
  if (watchedClient === api) return;
  watchedClient = api;
  api.events$.subscribe((event: ServerEvent) => {
    const nodeId = 'cell_value' in event ? event.cell_value.row_id
      : 'row_deleted' in event ? event.row_deleted.row_id
        : 'many_to_many' in event ? event.many_to_many.data.row_id
          : null;
    if (!nodeId) return;
    for (const [boardId, nodes] of nodesOfBoard) if (nodes.has(nodeId)) redrawBoardPicture(boardId);
  });
}

const looksDark = (): boolean => typeof document !== 'undefined' && isDarkColor(getComputedStyle(document.body).backgroundColor);

/** The board's picture from this tab's or device's copy at once (then the server's, if it differs), else the server's. */
async function drawBoard(boardId: string): Promise<BoardPicture> {
  try {
    const api = await getSyncClient();
    watchBoards(api);
    const copy = peekBoard(api, boardId) ?? (await cachedBoard(api, boardId));
    if (!copy) return await drawn(boardId, await fetchBoard(api, boardId));
    void drawServerCopy(api, boardId, copy);
    return await drawn(boardId, copy);
  } catch (error) {
    // Tried again when the board changes or the page is opened again; the cell still opens the board.
    pictures.delete(boardId);
    logger.warn({ error: String(error), boardId }, 'drawing cell: could not draw the board’s picture');
    return null;
  }
}

/** The server's copy, drawn instead when it differs from the one shown (changed elsewhere meanwhile). */
async function drawServerCopy(api: SyncClient, boardId: string, shown: Board): Promise<void> {
  try {
    const fresh = await fetchBoard(api, boardId);
    if (JSON.stringify(fresh.items) === JSON.stringify(shown.items)) return;
    pictures.set(boardId, drawn(boardId, fresh));
    boardPictureChanged$.next(boardId);
  } catch (error) {
    logger.warn({ error: String(error), boardId }, 'drawing cell: could not read the board from the server; its picture is this device’s copy');
  }
}

async function drawn(boardId: string, board: Board): Promise<BoardPicture> {
  const started = performance.now();
  nodesOfBoard.set(boardId, new Set([boardId, ...board.items.map((item) => item.id)]));
  if (board.items.length === 0) return null;
  const { exportToSvg, restoreElements } = await import('@excalidraw/excalidraw');
  const elements = restoreElements(board.items.map((item) => elementOfItem(item) as ExcalidrawElement), null);
  const svg = await exportToSvg({
    elements,
    appState: { exportBackground: false, exportWithDarkMode: looksDark(), viewBackgroundColor: 'transparent' },
    files: await pictureFilesOf(elements),
    exportPadding: 8,
  });
  logger.info({ boardId, items: board.items.length, ms: Math.round(performance.now() - started) }, 'drawing cell: picture drawn');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.outerHTML)}`;
}
