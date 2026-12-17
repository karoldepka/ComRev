import { clampImageWidth, showImageWidth, shownImageWidth } from './imageSize';

/**
 * Resizing pictures in cell text by their corner, in the editor and in shown cells alike (mouse, pen or finger).
 * Double-click on the corner: the usual size again. Escape while dragging: as it was.
 */

const HANDLE_CLASS = 'image-resize-handle';
/** On a shown picture (bubbles), once resized: the cell's text is to be changed. Cancelled: it may not be. */
export const IMAGE_RESIZED = 'structable:image-resized';
export type ImageResized = { fileId: string; index: number; width: number | undefined };

/** The corner to drag, put after a picture. */
export function imageResizeHandle(): HTMLElement {
  const handle = document.createElement('span');
  handle.className = HANDLE_CLASS;
  handle.title = 'Drag to resize (double-click: the usual size)';
  return handle;
}

const handleOf = (event: Event): Element | null =>
  (event.target instanceof Element ? event.target.closest(`.${HANDLE_CLASS}`) : null);

const imageOf = (handle: Element): HTMLImageElement | null => handle.parentElement?.querySelector('img') ?? null;

/** Tells whoever keeps the text: the editor (its content changed), or the cell showing it (which may refuse). */
function tellResized(image: HTMLImageElement, before: number | undefined): void {
  const editor = image.closest('.cell-editor');
  if (editor) {
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
    return;
  }
  const fileId = image.dataset.fileId;
  const shownText = image.closest('.markdown-text, .formatted-text');
  if (!fileId || !shownText) return;
  const index = [...shownText.querySelectorAll(`img[data-file-id="${CSS.escape(fileId)}"]`)].indexOf(image);
  const detail: ImageResized = { fileId, index, width: shownImageWidth(image) };
  const accepted = image.dispatchEvent(new CustomEvent(IMAGE_RESIZED, { bubbles: true, cancelable: true, detail }));
  if (!accepted) showImageWidth(image, before);
}

export function resizeImage(image: HTMLImageElement, width: number | undefined): void {
  const before = shownImageWidth(image);
  if (before === width) return;
  showImageWidth(image, width);
  tellResized(image, before);
}

function dragCorner(image: HTMLImageElement, start: PointerEvent): void {
  const before = shownImageWidth(image);
  const startWidth = image.getBoundingClientRect().width;
  let moved = false;
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    moved ||= Math.abs(event.clientX - start.clientX) > 2;
    if (moved) showImageWidth(image, startWidth + event.clientX - start.clientX);
  };
  const stop = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', onKeyDown, true);
    document.documentElement.classList.remove('resizing-image');
  };
  const finish = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    stop();
    // As wide as it got: a narrow column stops it before the pointer.
    if (!moved) return;
    showImageWidth(image, clampImageWidth(image.getBoundingClientRect().width));
    tellResized(image, before);
  };
  const cancel = () => { stop(); showImageWidth(image, before); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', onKeyDown, true);
  document.documentElement.classList.add('resizing-image');
}

/** A press on the corner is only that: no caret move, no cell selected, no link followed, no viewer opened. */
function keepToHandle(event: Event): void {
  if (!handleOf(event)) return;
  event.preventDefault();
  event.stopPropagation();
}

/** Makes every picture's corner work, for the whole app; returns the way to stop it. */
export function enableImageResizing(): () => void {
  const onPointerDown = (event: PointerEvent) => {
    const handle = handleOf(event);
    const image = handle && imageOf(handle);
    keepToHandle(event);
    if (image && event.button === 0) dragCorner(image, event);
  };
  const onDoubleClick = (event: MouseEvent) => {
    const handle = handleOf(event);
    const image = handle && imageOf(handle);
    keepToHandle(event);
    if (image) resizeImage(image, undefined);
  };
  const kept = ['mousedown', 'click', 'dragstart'];
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('dblclick', onDoubleClick, true);
  kept.forEach((type) => document.addEventListener(type, keepToHandle, true));
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('dblclick', onDoubleClick, true);
    kept.forEach((type) => document.removeEventListener(type, keepToHandle, true));
  };
}
