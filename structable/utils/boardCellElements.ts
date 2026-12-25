import { boardPicture, boardPictureChanged$ } from '../components/board/boardPictures';
import { openBoardInDialog } from '../services/boardCells';

/**
 * A drawing in cell text, on the page (DrawingCell, see services/boardCells.ts): the picture of its board (a
 * placeholder while nothing is drawn) and its name; a click opens the board to draw on. The editor shows it as an
 * embedded cell (embeddedCells.ts) with the same picture.
 */

export const BOARD_CELL_CLASS = 'board-cell';
const PICTURE_CLASS = 'board-cell-picture';
const BOARD_CELL_SELECTOR = `.${BOARD_CELL_CLASS}[data-board-id]`;

/** The picture of a drawing (hidden until drawn). */
export function boardPictureElement(name: string): HTMLImageElement {
  const image = document.createElement('img');
  image.className = PICTURE_CLASS;
  image.alt = name;
  image.decoding = 'async';
  image.hidden = true;
  return image;
}

/** What shows while a drawing has nothing on it (its words come from CSS: not part of the cell's text or title). */
export function emptyDrawingElement(): HTMLElement {
  const empty = document.createElement('span');
  empty.className = 'board-cell-empty';
  empty.setAttribute('aria-label', 'Empty drawing');
  return empty;
}

/** A drawing shown in cell text: its picture and its name; a click opens it (when `interactive`). */
export function boardCellElement(name: string, boardId: string, interactive: boolean): HTMLElement {
  const cell = document.createElement('span');
  cell.className = BOARD_CELL_CLASS;
  cell.dataset.boardId = boardId;
  if (interactive) cell.title = `${name}: click to draw on it`;
  const caption = document.createElement('span');
  caption.className = 'board-cell-name';
  caption.textContent = name;
  cell.append(boardPictureElement(name), emptyDrawingElement(), caption);
  return cell;
}

/** Gives a drawing its board's picture (or the empty placeholder). */
function showPicture(cell: HTMLElement): void {
  const boardId = cell.dataset.boardId;
  if (!boardId) return;
  cell.classList.add('is-loading');
  void boardPicture(boardId).then((picture) => {
    const image = cell.querySelector<HTMLImageElement>(`img.${PICTURE_CLASS}`);
    cell.classList.remove('is-loading');
    cell.classList.toggle('is-empty', !picture);
    if (!image) return;
    if (picture) image.src = picture;
    image.hidden = !picture;
  });
}

let watching = false;

/** Drawings on the page follow their boards: a board drawn on (here or elsewhere) shows its new picture. */
function followBoards(): void {
  if (watching) return;
  watching = true;
  boardPictureChanged$.subscribe((boardId) => {
    document.querySelectorAll<HTMLElement>(`${BOARD_CELL_SELECTOR}[data-board-id="${CSS.escape(boardId)}"]`).forEach(showPicture);
  });
}

/** Shows the pictures of the drawings under `root`. */
export function fillBoardPictures(root: ParentNode): void {
  const cells = root.querySelectorAll<HTMLElement>(BOARD_CELL_SELECTOR);
  if (cells.length === 0) return;
  followBoards();
  cells.forEach(showPicture);
}

/** Opens the drawing clicked (its board, to draw on); true when the click was on one. */
export function openClickedBoard(target: EventTarget | null, within?: Element): boolean {
  if (!(target instanceof Element)) return false;
  const cell = target.closest<HTMLElement>(BOARD_CELL_SELECTOR);
  if (!cell?.dataset.boardId || (within && !within.contains(cell)) || target.closest('.embedded-cell-title, .embedded-cell-remove')) return false;
  openBoardInDialog(cell.dataset.boardId);
  return true;
}
