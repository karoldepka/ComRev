import DOMPurify from 'dompurify';
import { fileImageLink } from './markdown';
import { settings$ } from '../services/settings';
import { looksLikeMarkdown, markdownWords } from './markdown';
import { showEmbeddedCells, showUrlPreviews, urlLinkPattern, withEmbeddedLinks } from './embeddedCells';
import { addImageFromSource, imageLink, imageLinkPattern } from '../services/fileStore';

/**
 * Basic formatting inside cell text: bold, italic, underline, strikethrough and line breaks, stored as those
 * HTML tags in the cell's string ("<b>Creator</b> Consciousness"). Text without them stays plain text (a "<"
 * typed in plain text is never read as markup), so only text that has formatting is HTML.
 */

const FORMAT_TAGS = ['b', 'strong', 'i', 'em', 'u', 's', 'mark', 'br'];
const HAS_FORMATTING = new RegExp(`<\\/?(${FORMAT_TAGS.join('|')})\\b[^>]*>`, 'i');

/** False where there is no DOM to sanitize with (server rendering): formatted text then shows as typed. */
export const canFormat = (): boolean => DOMPurify.isSupported;

/** The string carries formatting tags (so it is HTML, shown formatted). */
export const hasFormatting = (text: string): boolean => HAS_FORMATTING.test(text);

/** Only the formatting tags, no attributes: everything else (scripts, links, styles, pasted markup) is dropped. */
export function sanitizeFormatting(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_TAGS: FORMAT_TAGS, ALLOWED_ATTR: [] });
}

/** Rich text can also contain image and page links (embedded cells); convert only those text nodes after sanitizing. */
export function sanitizeFormattingWithImages(html: string, interactive = true): string {
  const holder = document.createElement('div');
  holder.innerHTML = sanitizeFormatting(html);
  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node as Text);
  for (const node of textNodes) {
    if (node.parentElement?.closest('code')) continue;
    const matches = [...node.data.matchAll(imageLinkPattern())];
    if (matches.length === 0) continue;
    const parts = document.createDocumentFragment();
    let end = 0;
    for (const match of matches) {
      const index = match.index ?? 0;
      if (index > end) parts.append(node.data.slice(end, index));
      parts.append(fileImageLink(match[1], match[2], interactive));
      end = index + match[0].length;
    }
    parts.append(node.data.slice(end));
    node.replaceWith(parts);
  }
  showUrlPreviews(holder, interactive);
  return holder.innerHTML;
}

/** What a cell editor holds, as the cell's value: formatted HTML, or plain text when nothing is formatted. */
export function editorValue(editor: HTMLElement): string {
  const content = withEmbeddedLinks(editor);
  toStoredTags(content);
  const html = sanitizeFormatting(content.innerHTML);
  return hasFormatting(html) ? html : content.textContent ?? '';
}

const BLOCK_TAGS = 'p, div, li, h1, h2, h3, h4, h5, h6, tr, blockquote, pre';

/**
 * Copied HTML holding pictures (part of a web page, a document) pasted at the caret: its words and basic
 * formatting, blocks as lines, each picture as an ImageCell kept as a file (else the picture would be dropped
 * when the cell is saved, as only formatting is kept). Undoable like typing.
 */
export function insertHtmlWithImages(editor: HTMLElement, html: string): void {
  const page = new DOMParser().parseFromString(html, 'text/html');
  page.querySelectorAll('img').forEach((image) => {
    const ref = addImageFromSource(image.getAttribute('src') ?? '', image.getAttribute('alt') ?? '');
    image.replaceWith(ref ? imageLink(ref.name, ref.id) : '');
  });
  page.body.querySelectorAll(BLOCK_TAGS).forEach((block) => block.append(page.createElement('br')));
  const content = sanitizeFormatting(page.body.innerHTML).trim().replace(/(<br\s*\/?>\s*)+$/i, '');
  document.execCommand('insertHTML', false, content);
  showEmbeddedCells(editor);
}

/** Formatting beyond the browser's Ctrl+B / I / U: strikethrough and highlight (stored as <s> and <mark>). */
export type ExtraFormat = 'strike' | 'highlight';

/**
 * The colour the editor highlights with (the browser's own command, so it toggles and undoes like bold); it is
 * shown themed (CSS) and stored as <mark>. Only this exact colour is read as a highlight, never a pasted one.
 */
const EDITOR_HIGHLIGHT = 'rgb(253, 224, 71)';

const isHighlight = (element: HTMLElement): boolean => element.style.backgroundColor === EDITOR_HIGHLIGHT;

/** Whether `node` is inside a highlight of its editor. */
function inHighlight(node: Node): boolean {
  for (let element = node instanceof HTMLElement ? node : node.parentElement; element; element = element.parentElement) {
    if (isHighlight(element)) return true;
    if (element.contentEditable === 'true') return false;
  }
  return false;
}

/**
 * Whether all the selected text is highlighted (at a caret: what is typed next). Read from the elements, not from
 * the colour the browser reports: that is the themed one painted over the highlight (CSS), never EDITOR_HIGHLIGHT.
 */
function selectionHighlighted(): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  // At a caret the toggle may not be in the text yet: only the browser knows it (Chrome tells it as backColor).
  if (range.collapsed) return inHighlight(range.startContainer) || document.queryCommandValue('backColor') === EDITOR_HIGHLIGHT;
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const selected: Node[] = [];
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
    if (!(node instanceof Text) || !range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (end > start) selected.push(node);
  }
  return selected.length > 0 && selected.every(inHighlight);
}

/** Toggles strikethrough or highlight on the selection in the focused cell editor. */
export function toggleFormat(format: ExtraFormat): void {
  if (format === 'strike') {
    document.execCommand('strikeThrough');
    return;
  }
  const highlighted = selectionHighlighted();
  document.execCommand('styleWithCSS', false, 'true');
  // 'initial', not 'transparent': with the latter, text typed after turning it off at a caret stays highlighted.
  document.execCommand('hiliteColor', false, highlighted ? 'initial' : EDITOR_HIGHLIGHT);
  document.execCommand('styleWithCSS', false, 'false');
}

const renamed = (element: Element, tag: string): Element => {
  const replacement = document.createElement(tag);
  replacement.append(...element.childNodes);
  element.replaceWith(replacement);
  return replacement;
};

/** The editor's own marks as stored tags: its highlight colour as <mark>, <strike> as <s> (in place). */
function toStoredTags(content: HTMLElement): void {
  // Highlights first: the browser may put the colour on the <b>, <strike>… itself, and renaming drops it.
  content.querySelectorAll<HTMLElement>('[style]').forEach((element) => {
    if (!isHighlight(element)) return;
    if (element.tagName === 'SPAN') {
      renamed(element, 'mark');
      return;
    }
    const mark = document.createElement('mark');
    mark.append(...element.childNodes);
    element.append(mark);
  });
  content.querySelectorAll('strike').forEach((strike) => renamed(strike, 's'));
}

/** Stored <mark>s as the editor's highlight (so the browser's command can toggle them off). */
function toEditorTags(editor: HTMLElement): void {
  editor.querySelectorAll('mark').forEach((mark) => {
    const span = renamed(mark, 'span') as HTMLElement;
    span.style.backgroundColor = EDITOR_HIGHLIGHT;
  });
}

/** Put a cell's value into an editor: formatted text as formatting, anything else as typed; images as thumbnails. */
export function fillEditor(editor: HTMLElement, value: string): void {
  if (hasFormatting(value)) editor.innerHTML = sanitizeFormatting(value);
  else editor.textContent = value;
  toEditorTags(editor);
  showEmbeddedCells(editor);
}

/** The words only (titles, menus, search, toasts): formatting tags and Markdown signs removed, entities decoded. */
export function plainText(text: string): string {
  if (!canFormat()) return text;
  const withoutImages = withoutImageLinks(text);
  if (!hasFormatting(withoutImages)) {
    return settings$.value.markdown && looksLikeMarkdown(withoutImages) ? markdownWords(withoutImages) : withoutImages;
  }
  const html = sanitizeFormatting(withoutImages).replace(/<br\s*\/?>/gi, ' ');
  const words = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
  return words.replace(urlLinkPattern(), (_link, title: string) => title).replace(/\s+/g, ' ').trim();
}

/** Text without its pasted images (`![name](files/<id>)`); only images: their names, so it is never blank. */
function withoutImageLinks(text: string): string {
  if (!imageLinkPattern().test(text)) return text;
  const rest = text.replace(imageLinkPattern(), ' ').replace(/[ \t]+/g, ' ').trim();
  if (rest.replace(/<br\s*\/?>/gi, '').trim()) return rest;
  return [...text.matchAll(imageLinkPattern())].map((match) => match[1] || 'image').join(', ');
}
