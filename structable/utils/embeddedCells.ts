import { addFileNow, fileUrl, imageLink, imageLinkPattern } from '../services/fileStore';
import { imageResizeHandle } from './imageResizing';
import { imageNameAndWidth, showImageWidth, shownImageWidth } from './imageSize';
import { knownUrlPreview, urlPreview, type UrlPreview } from '../services/urlPreview';
import { boardLink, boardLinkPattern, NEW_DRAWING_NAME } from '../services/boardCells';
import { BOARD_CELL_CLASS, boardPictureElement, emptyDrawingElement, fillBoardPictures } from './boardCellElements';

/**
 * Cells inside a cell's text: an image (ImageCell, stored as `![name](files/<id>)`, resizable) and a web page's preview
 * (UrlPreviewCell, stored as `[title](https://…)`). In the editor each is one piece of the text (the caret goes
 * around it, Backspace or its ✕ removes it whole: embeddedCellEditing.ts) whose name is itself editable; the cell stores it back as its link.
 * Shown (not edited), a page link gets the page's picture from its preview (kept on the device).
 */

export const EMBEDDED_SELECTOR = '[data-embedded-cell]';
export const TITLE_CLASS = 'embedded-cell-title';
export const REMOVE_CLASS = 'embedded-cell-remove';

/** A page's link in cell text; group 1: its title, group 2: its address. Not an image link (`![…](…)`). */
export const urlLinkPattern = (): RegExp => /(?<!!)\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g;

const linkTitle = (title: string): string => title.replace(/[[\]\n]/g, ' ').trim();

/** `[title](address)`: how a page's preview is stored (the address escaped so it ends at its `)`). */
export const urlLink = (title: string, url: string): string =>
  `[${linkTitle(title) || url}](${url.replace(/[()\s]/g, (sign) => encodeURIComponent(sign))})`;

/** The text when it is one web address (what pasting turns into a preview), else null. */
export function singleUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
  try {
    return new URL(trimmed).href;
  } catch {
    return null;
  }
}

/** "example.com/docs": a page's name until its preview tells the real one. */
export function urlShortName(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, '')}${parsed.pathname.replace(/\/$/, '')}`;
  } catch {
    return url;
  }
}

/** The editable name inside an embedded cell. */
function titleElement(title: string): HTMLElement {
  const element = document.createElement('span');
  element.className = TITLE_CLASS;
  element.contentEditable = 'true';
  element.spellcheck = true;
  element.textContent = title;
  return element;
}

/** The ✕ of an embedded cell (drawn by CSS: no text of its own). */
function removeButton(label: string): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = REMOVE_CLASS;
  button.tabIndex = -1;
  button.title = `${label} (Backspace)`;
  button.setAttribute('aria-label', label);
  return button;
}

type EmbeddedKind = 'image' | 'url' | 'board';

const REMOVE_LABELS: Record<EmbeddedKind, string> = { image: 'Remove the picture', url: 'Remove the link', board: 'Remove the drawing' };

function embeddedCell(kind: EmbeddedKind, className: string): HTMLElement {
  const cell = document.createElement('span');
  cell.className = `embedded-cell ${className}`;
  cell.dataset.embeddedCell = kind;
  cell.contentEditable = 'false';
  cell.append(removeButton(REMOVE_LABELS[kind]));
  return cell;
}

/** DrawingCell in the editor: the picture of its board (a click opens it to draw on) and its editable name. */
function boardEditorCell(name: string, boardId: string): HTMLElement {
  const cell = embeddedCell('board', BOARD_CELL_CLASS);
  cell.dataset.boardId = boardId;
  cell.title = 'Click the drawing to draw on it';
  cell.append(boardPictureElement(name), emptyDrawingElement(), titleElement(name || NEW_DRAWING_NAME));
  return cell;
}

/** ImageCell in the editor: the thumbnail of uploaded image `id` (its local copy while pending) and its name. */
function imageCell(written: string, id: string): HTMLElement {
  const { name, width } = imageNameAndWidth(written);
  const cell = embeddedCell('image', 'image-cell');
  cell.dataset.fileId = id;
  const image = document.createElement('img');
  image.className = 'cell-editor-image';
  image.src = fileUrl({ id });
  image.alt = name;
  showImageWidth(image, width);
  const picture = document.createElement('span');
  picture.className = 'resizable-image';
  picture.append(image, imageResizeHandle());
  cell.append(picture, titleElement(name));
  return cell;
}

/** The picture of a page's preview (hidden until known). */
function previewImage(): HTMLImageElement {
  const image = document.createElement('img');
  image.className = 'url-preview-image';
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  image.loading = 'lazy';
  image.hidden = true;
  return image;
}

/** UrlPreviewCell in the editor: the page's picture and its editable title. */
export function urlPreviewCell(title: string, url: string): HTMLElement {
  const cell = embeddedCell('url', 'url-preview-cell');
  cell.dataset.url = url;
  cell.title = url;
  cell.append(previewImage(), titleElement(title));
  return cell;
}

/** UrlPreviewCell shown: a link to the page (a plain box when not interactive) with its picture and title. */
export function urlPreviewElement(title: string, url: string, interactive: boolean): HTMLElement {
  const element = document.createElement(interactive ? 'a' : 'span');
  element.className = 'url-preview-cell';
  element.dataset.url = url;
  element.title = url;
  if (element instanceof HTMLAnchorElement) {
    element.href = url;
    element.target = '_blank';
    element.rel = 'noopener noreferrer';
  }
  const titleSpan = document.createElement('span');
  titleSpan.className = 'url-preview-title';
  titleSpan.textContent = title || urlShortName(url);
  element.append(previewImage(), titleSpan);
  return element;
}

/** Replaces the links in the text nodes under `root` (formatting stays) with what `make` builds of each. */
export function replaceLinks(root: HTMLElement, pattern: () => RegExp, make: (match: RegExpMatchArray) => Node): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node as Text);
  for (const node of textNodes) {
    if (node.parentElement?.closest('code, [data-embedded-cell], .url-preview-cell')) continue;
    const matches = [...node.data.matchAll(pattern())];
    if (matches.length === 0) continue;
    const parts = document.createDocumentFragment();
    let end = 0;
    for (const match of matches) {
      const index = match.index ?? 0;
      if (index > end) parts.append(node.data.slice(end, index));
      parts.append(make(match));
      end = index + match[0].length;
    }
    parts.append(node.data.slice(end));
    node.replaceWith(parts);
  }
}

/** Shows the image and page links in an editor's text as embedded cells. */
export function showEmbeddedCells(editor: HTMLElement): void {
  replaceLinks(editor, imageLinkPattern, (match) => imageCell(match[1], match[2]));
  replaceLinks(editor, urlLinkPattern, (match) => urlPreviewCell(match[1], match[2]));
  replaceLinks(editor, boardLinkPattern, (match) => boardEditorCell(match[1], match[2]));
  fillUrlPreviews(editor);
  fillBoardPictures(editor);
}

/** Shows the page links in rendered cell text as previews (images are shown by their own renderer). */
export function showUrlPreviews(root: HTMLElement, interactive: boolean): void {
  replaceLinks(root, urlLinkPattern, (match) => urlPreviewElement(match[1], match[2], interactive));
}

const cellTitle = (cell: Element): string => cell.querySelector(`.${TITLE_CLASS}`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** A copy of the editor's content with each embedded cell back as its link (what the cell stores). */
export function withEmbeddedLinks(editor: HTMLElement): HTMLElement {
  const copy = editor.cloneNode(true) as HTMLElement;
  copy.querySelectorAll<HTMLElement>(EMBEDDED_SELECTOR).forEach((cell) => {
    const kind = cell.dataset.embeddedCell as EmbeddedKind;
    const link = kind === 'image'
      ? imageLink(cellTitle(cell) || 'image', cell.dataset.fileId ?? '', shownImageWidth(cell.querySelector<HTMLImageElement>('img.cell-editor-image')))
      : kind === 'board' ? boardLink(cellTitle(cell), cell.dataset.boardId ?? '') : urlLink(cellTitle(cell), cell.dataset.url ?? '');
    cell.replaceWith(link);
  });
  return copy;
}

function showPreview(cell: HTMLElement, preview: UrlPreview): void {
  // Named only after its address (pasted before its preview arrived): the page's title instead.
  const title = cell.querySelector<HTMLElement>('.url-preview-title');
  const url = cell.dataset.url ?? '';
  if (title && preview.title && title.textContent === urlShortName(url)) title.textContent = preview.title;
  const image = cell.querySelector<HTMLImageElement>('img.url-preview-image');
  if (image && preview.image) {
    image.onerror = () => { image.hidden = true; };
    image.src = preview.image;
    image.hidden = false;
  }
  const about = [preview.site_name, preview.description].filter(Boolean).join(' — ');
  cell.title = about ? `${about}\n${cell.dataset.url}` : cell.dataset.url ?? '';
}

/** Gives each page preview under `root` its picture (from this device, else fetched once). */
export function fillUrlPreviews(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('.url-preview-cell[data-url]').forEach((cell) => {
    const url = cell.dataset.url ?? '';
    const known = knownUrlPreview(url);
    if (known) { showPreview(cell, known); return; }
    void urlPreview(url).then((preview) => { if (preview && cell.isConnected) showPreview(cell, preview); });
  });
}

/** Pasted images, kept on the device (then uploaded), as ImageCells at the caret (undoable like typing). */
export function insertEditorImages(files: File[]): void {
  const html = files.map(addFileNow).map((ref) => imageCell(ref.name, ref.id).outerHTML).join('');
  document.execCommand('insertHTML', false, html);
}

/**
 * A pasted web address as a UrlPreviewCell at the caret: at once, named after the address; when the page's
 * preview arrives, its title and picture (unless the name was changed meanwhile). `editor` gets an input event.
 */
export function insertUrlPreview(editor: HTMLElement, url: string): void {
  const placeholder = urlShortName(url);
  const marker = `url-preview-${Math.random().toString(36).slice(2)}`;
  const cell = urlPreviewCell(placeholder, url);
  cell.dataset.marker = marker;
  document.execCommand('insertHTML', false, cell.outerHTML);
  const inserted = editor.querySelector<HTMLElement>(`[data-marker="${marker}"]`);
  if (!inserted) return;
  delete inserted.dataset.marker;
  void urlPreview(url).then((preview) => {
    if (!preview || !inserted.isConnected) return;
    const title = inserted.querySelector(`.${TITLE_CLASS}`);
    if (title && preview.title && title.textContent === placeholder) title.textContent = preview.title;
    showPreview(inserted, preview);
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
}

/** A drawing (its board) at the caret; `editor` gets an input event once it is in. */
export function insertEditorDrawing(editor: HTMLElement, boardId: string): void {
  const marker = `drawing-${boardId}`;
  const cell = boardEditorCell(NEW_DRAWING_NAME, boardId);
  cell.dataset.marker = marker;
  document.execCommand('insertHTML', false, cell.outerHTML);
  const inserted = editor.querySelector<HTMLElement>(`[data-marker="${marker}"]`);
  if (!inserted) return;
  delete inserted.dataset.marker;
  fillBoardPictures(editor);
  editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
}
