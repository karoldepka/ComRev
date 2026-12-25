import { BehaviorSubject } from 'rxjs';
import { createBoard } from './boards';
import { getSyncClient } from './syncClient';
import logger from '../utils/logger';

/**
 * A drawing in a cell's text (DrawingCell): a whiteboard of its own (a Board node), shown in the cell as a picture of
 * what is drawn on it, like a pasted image, and opened to draw on (BoardDialog). Stored in the text as
 * `![name](board/<board id>)`, beside image links (`![name](files/<id>)`).
 */

export const BOARD_LINK_PREFIX = 'board/';

/** What a new drawing is called (its name in the cell is editable, as a picture's). */
export const NEW_DRAWING_NAME = 'Drawing';

/** `![name](board/<id>)`: how a drawing is stored in cell text. */
export const boardLink = (name: string, boardId: string): string =>
  `![${name.replace(/[[\]\n|]/g, ' ').trim() || NEW_DRAWING_NAME}](${BOARD_LINK_PREFIX}${boardId})`;

/** Drawing links in cell text; group 1: the name, group 2: the board's id (a nanoid). */
export const boardLinkPattern = (): RegExp => new RegExp(`!\\[([^\\]\\n]*)\\]\\(${BOARD_LINK_PREFIX}([A-Za-z0-9_-]+)\\)`, 'g');

/** The board a link of this app points at (`…/b/<id>`, pasted), else null. */
export function boardOfAddress(address: string, origin = typeof window === 'undefined' ? '' : window.location.origin): string | null {
  try {
    const url = new URL(address);
    if (url.origin !== origin) return null;
    return /^\/b\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** A new, empty drawing (a board node, made on this device first like every change); its board's id. */
export async function newDrawing(): Promise<string> {
  const api = await getSyncClient();
  const boardId = createBoard(api, NEW_DRAWING_NAME);
  logger.info({ boardId }, 'drawing cell: new drawing made');
  return boardId;
}

/** The drawing open to draw on (one at a time, over the page); null when none is. */
export const openedBoard$ = new BehaviorSubject<string | null>(null);

export function openBoardInDialog(boardId: string): void {
  logger.info({ boardId }, 'drawing cell: opened to draw');
  openedBoard$.next(boardId);
}

export function closeBoardDialog(): void {
  openedBoard$.next(null);
}
