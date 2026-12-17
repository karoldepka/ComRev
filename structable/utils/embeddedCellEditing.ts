import { EMBEDDED_SELECTOR, REMOVE_CLASS, TITLE_CLASS } from './embeddedCells';
import { resizeImage } from './imageResizing';

/**
 * Selecting and removing the embedded cells (pictures, page previews) in an editor. The browser does neither well: a
 * cell is not editable but the name in it is, so Backspace next to one does nothing, or takes away far more.
 */

const SELECTED_CLASS = 'embedded-cell--selected';

const cellAt = (node: Node | null): HTMLElement | null =>
  (node instanceof Element ? node : node?.parentElement ?? null)?.closest<HTMLElement>(EMBEDDED_SELECTOR) ?? null;

const selectedCell = (editor: HTMLElement): HTMLElement | null => editor.querySelector<HTMLElement>(`.${SELECTED_CLASS}`);

function setSelection(place: (range: Range) => void): void {
  const range = document.createRange();
  place(range);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Marks a cell as the one the next key is for, until the caret goes elsewhere. */
function selectCell(editor: HTMLElement, cell: HTMLElement): void {
  editor.focus({ preventScroll: true });
  setSelection((range) => range.selectNode(cell));
  cell.classList.add(SELECTED_CLASS);
  // The selection just made is reported a moment later: only what comes after it is the caret going elsewhere.
  setTimeout(() => {
    document.addEventListener('selectionchange', () => cell.classList.remove(SELECTED_CLASS), { once: true });
  }, 50);
}

/** Takes the cell out of the text (the caret stays there); undone with Ctrl+Z like typing. */
export function removeEmbeddedCell(editor: HTMLElement, cell: HTMLElement): void {
  editor.focus({ preventScroll: true });
  setSelection((range) => range.selectNode(cell));
  document.execCommand('delete');
  if (!cell.isConnected) return;
  setSelection((range) => { range.setStartBefore(cell); range.collapse(true); });
  cell.remove();
  editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

/** What the text is made of, in order: pieces of text, line breaks, embedded cells. */
function piecesOf(editor: HTMLElement): Node[] {
  const isPiece = (node: Node) => node.nodeName === 'BR' || (node instanceof Element && node.matches(EMBEDDED_SELECTOR));
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node.parentElement !== editor && cellAt(node.parentNode)) return NodeFilter.FILTER_REJECT;
    if (node instanceof Text) return node.data ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    return isPiece(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
  });
  const pieces: Node[] = [];
  while (walker.nextNode()) pieces.push(walker.currentNode);
  return pieces;
}

const indexInParent = (node: Node): number => [...(node.parentNode?.childNodes ?? [])].indexOf(node as ChildNode);

/** The embedded cell right before (or after) the caret, with nothing in between. */
function cellNextToCaret(editor: HTMLElement, side: 'before' | 'after'): HTMLElement | null {
  const selection = window.getSelection();
  if (!selection?.isCollapsed || !selection.focusNode || !editor.contains(selection.focusNode)) return null;
  const { focusNode, focusOffset } = selection;
  if (focusNode instanceof Text) {
    const between = side === 'after' ? focusNode.data.slice(focusOffset) : focusNode.data.slice(0, focusOffset);
    if (between) return null;
  }
  const caret = selection.getRangeAt(0);
  const pieces = piecesOf(editor);
  const next = side === 'after'
    ? pieces.find((piece) => caret.comparePoint(piece.parentNode!, indexInParent(piece)) >= 0)
    : pieces.filter((piece) => caret.comparePoint(piece.parentNode!, indexInParent(piece) + 1) <= 0).at(-1);
  return next instanceof HTMLElement && next.matches(EMBEDDED_SELECTOR) ? next : null;
}

/** The cell Backspace / Delete is to take away: the selected one, the one whose emptied name is edited, or the next one. */
function cellToRemove(editor: HTMLElement, side: 'before' | 'after'): HTMLElement | null {
  const selected = selectedCell(editor);
  if (selected) return selected;
  const focusNode = window.getSelection()?.focusNode ?? null;
  const around = focusNode && editor.contains(focusNode) ? cellAt(focusNode) : null;
  if (!around) return cellNextToCaret(editor, side);
  const title = (focusNode instanceof Element ? focusNode : focusNode?.parentElement)?.closest(`.${TITLE_CLASS}`);
  return title?.textContent?.trim() ? null : around;
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** How much one press of the resizing keys changes a picture's width. */
const RESIZE_STEP = 1.1;

/** Alt+Shift+→ / ← : the selected picture larger / smaller. */
function resizeSelected(editor: HTMLElement, event: KeyLike): boolean {
  if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return false;
  const image = selectedCell(editor)?.querySelector<HTMLImageElement>('img.cell-editor-image');
  if (!image) return false;
  const { width } = image.getBoundingClientRect();
  resizeImage(image, Math.round(event.key === 'ArrowRight' ? width * RESIZE_STEP : width / RESIZE_STEP));
  return true;
}

/** Keys that concern an embedded cell: take it away, resize it, or type after it. True: nothing else is to happen. */
export function handleEmbeddedCellKey(editor: HTMLElement, event: KeyLike): boolean {
  if (event.key === 'Backspace' || event.key === 'Delete') {
    const cell = cellToRemove(editor, event.key === 'Delete' ? 'after' : 'before');
    if (cell) removeEmbeddedCell(editor, cell);
    return cell !== null;
  }
  if (resizeSelected(editor, event)) return true;
  // Typing with a picture selected adds to the text after it (never replaces the picture by one key).
  const selected = event.key.length === 1 && !event.ctrlKey && !event.metaKey ? selectedCell(editor) : null;
  if (selected) setSelection((range) => { range.setStartAfter(selected); range.collapse(true); });
  return false;
}

/** A click on an embedded cell: its ✕ takes it away, its picture selects it. */
export function handleEmbeddedCellClick(editor: HTMLElement, target: EventTarget): void {
  const cell = target instanceof Element ? cellAt(target) : null;
  if (!cell || !(target instanceof Element)) return;
  if (target.closest(`.${REMOVE_CLASS}`)) removeEmbeddedCell(editor, cell);
  else if (!target.closest(`.${TITLE_CLASS}`)) selectCell(editor, cell);
}

/** A press on a cell's ✕ must not take the focus from the text. */
export const isOnRemoveButton = (target: EventTarget): boolean => target instanceof Element && target.closest(`.${REMOVE_CLASS}`) !== null;
