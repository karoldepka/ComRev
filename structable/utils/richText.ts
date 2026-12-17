import DOMPurify from 'dompurify';
import { fileImageLink } from './markdown';
import { settings$ } from '../services/settings';
import { looksLikeMarkdown, markdownWords } from './markdown';
import { COLORED, keepOnlyTextStyles, selectedTexts, storedStyleElement, STYLE_TAG, styleClassesToMarkers } from './textStyles';
import { showEmbeddedCells, showUrlPreviews, urlLink, urlLinkPattern, withEmbeddedLinks } from './embeddedCells';
import { imageNameAndWidth } from './imageSize';
import { addImageFromSource, imageLink, imageLinkPattern } from '../services/fileStore';

/**
 * Basic formatting inside cell text: bold, italic, underline, strikethrough, line breaks and text styles (a <span>
 * with only a style's class, textStyles.ts), stored as those HTML tags in the cell's string ("<b>Creator</b> Consciousness"). Text without them stays plain text (a "<"
 * typed in plain text is never read as markup), so only text that has formatting is HTML.
 */

const FORMAT_TAGS = ['b', 'strong', 'i', 'em', 'u', 's', 'mark', 'br'];
const HAS_FORMATTING = new RegExp(`<\\/?(${FORMAT_TAGS.join('|')})\\b[^>]*>|${STYLE_TAG}`, 'i');
/** Also a style's span with more on it, as pasted from a page: sanitizing leaves it only the class. */
const MAY_HAVE_STYLES = /<span\b[^>]*\bclass="[^"]*\btext-/i;

/** False where there is no DOM to sanitize with (server rendering): formatted text then shows as typed. */
export const canFormat = (): boolean => DOMPurify.isSupported;

/** The string carries formatting tags (so it is HTML, shown formatted). */
export const hasFormatting = (text: string): boolean => HAS_FORMATTING.test(text);

/** Only the formatting tags, no attributes but a text style's class: everything else (scripts, links, pasted markup) is dropped. */
export function sanitizeFormatting(html: string): string {
  if (!MAY_HAVE_STYLES.test(html)) return DOMPurify.sanitize(html, { ALLOWED_TAGS: FORMAT_TAGS, ALLOWED_ATTR: [] });
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [...FORMAT_TAGS, 'span'], ALLOWED_ATTR: ['class'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM_FRAGMENT: true,
  });
  keepOnlyTextStyles(clean);
  const holder = document.createElement('div');
  holder.append(clean);
  return holder.innerHTML;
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

/** Formatted text as elements (only formatting tags), to change its words; `storedText` turns it back. */
export function formattedContent(text: string): HTMLElement {
  const content = document.createElement('div');
  content.innerHTML = sanitizeFormatting(text);
  return content;
}

/** Content as a cell's value: formatted HTML, or plain text when nothing (left) is formatted. */
export function storedText(content: HTMLElement): string {
  const html = sanitizeFormatting(content.innerHTML);
  return hasFormatting(html) ? html : content.textContent ?? '';
}

/** Removes formatting left around no text (its words were removed). */
export function dropEmptyFormatting(content: HTMLElement): void {
  [...content.querySelectorAll([...FORMAT_TAGS, 'span'].filter((tag) => tag !== 'br').join(','))].reverse().forEach((element) => {
    if (!element.textContent && !element.querySelector('br')) element.remove();
  });
}

/** What a cell editor holds, as the cell's value: formatted HTML, or plain text when nothing is formatted. */
export function editorValue(editor: HTMLElement): string {
  const content = withEmbeddedLinks(editor);
  blocksAsLines(content);
  toStoredTags(content);
  return storedText(content);
}

const BLOCK_TAGS = 'p, div, ul, ol, li, h1, h2, h3, h4, h5, h6, table, tr, blockquote, pre';

/**
 * Pasted blocks (paragraphs, list items, table rows) as lines, in place: a cell keeps only basic formatting, so
 * without line breaks "one" and "two" in two paragraphs would be saved as "onetwo".
 */
function blocksAsLines(content: HTMLElement): void {
  if (!content.querySelector(BLOCK_TAGS)) return;
  content.querySelectorAll('td + td, td + th, th + td, th + th').forEach((cell) => cell.prepend(' '));
  let hasText = false;
  let breakDue = false;
  const beginLine = (node: Node) => {
    if (breakDue) node.parentNode?.insertBefore(document.createElement('br'), node);
    breakDue = false;
    hasText = true;
  };
  const visit = (parent: Node) => {
    for (const node of [...parent.childNodes]) {
      if (node instanceof Text) {
        // The spaces and newlines between blocks in the copied page's source are not text.
        if (!node.data.trim() && (breakDue || !hasText)) node.remove();
        else beginLine(node);
      } else if (node.nodeName === 'BR') {
        beginLine(node);
        // The last break of a block only holds its (empty) line open.
        if (parent !== content && parent instanceof Element && parent.matches(BLOCK_TAGS) && node === parent.lastChild) parent.removeChild(node);
      } else if (node instanceof Element) {
        const isBlock = node.matches(BLOCK_TAGS);
        if (isBlock && hasText) breakDue = true;
        visit(node);
        if (isBlock && hasText) breakDue = true;
      }
    }
  };
  visit(content);
}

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
  blocksAsLines(page.body);
  const content = sanitizeFormatting(page.body.innerHTML).trim().replace(/(<br\s*\/?>\s*)+$/i, '');
  document.execCommand('insertHTML', false, content);
  showEmbeddedCells(editor);
}

/** A cell's value (formatting, pictures and page links included) put in at the caret. Undoable like typing. */
export function insertCellText(editor: HTMLElement, value: string): void {
  const html = hasFormatting(value) ? formattedContent(value) : document.createElement('div');
  if (!hasFormatting(value)) html.textContent = value;
  toEditorTags(html);
  document.execCommand('insertHTML', false, html.innerHTML);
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
  const selected = selectedTexts();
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
  const replacement = element.ownerDocument.createElement(tag);
  replacement.append(...element.childNodes);
  element.replaceWith(replacement);
  return replacement;
};

/** The editor's own marks as stored tags: its highlight colour as <mark>, a text style's as its <span>, <strike> as <s> (in place). */
function toStoredTags(content: HTMLElement): void {
  // Highlights first: the browser may put the colour on the <b>, <strike>… itself, and renaming drops it.
  content.querySelectorAll<HTMLElement>(COLORED).forEach((element) => {
    // One element may carry both; the marked element itself stays if it is a tag of its own (<b>), a bare span goes.
    const marks = [storedStyleElement(element), isHighlight(element) ? document.createElement('mark') : undefined];
    marks.forEach((mark) => {
      if (!mark) return;
      mark.append(...element.childNodes);
      element.append(mark);
    });
  });
  content.querySelectorAll('strike').forEach((strike) => renamed(strike, 's'));
}

/** Stored <mark>s and text styles as the editor's own marks (so the browser's command can toggle them off). */
function toEditorTags(editor: HTMLElement): void {
  styleClassesToMarkers(editor);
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

/** Signs that text from another app is HTML: the tags outliners write in names and notes, or an entity. */
const HTML_SIGNS = /<\/?(b|strong|i|em|u|s|strike|del|mark|a|span|code|br|time|mention)\b[^>]*>|&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/i;

/**
 * Text of another app's outline as a cell's value. Workflowy writes names and notes as HTML ("a <b>b</b> &amp; c"):
 * formatting is kept, links become page links. Text that is not HTML stays as it is.
 */
export function textFromHtml(text: string): string {
  if (!canFormat() || !HTML_SIGNS.test(text)) return text;
  const content = new DOMParser().parseFromString(text, 'text/html').body;
  content.querySelectorAll('a[href]').forEach((link) => {
    const address = link.getAttribute('href') ?? '';
    const title = link.textContent?.trim() ?? '';
    if (/^https?:\/\//i.test(address)) link.replaceWith(title && title !== address ? urlLink(title, address) : address);
  });
  content.querySelectorAll('strike, del').forEach((element) => renamed(element, 's'));
  content.normalize();
  const stored = storedText(content);
  // In formatted (HTML) text a line break is <br>; a newline would vanish.
  return hasFormatting(stored) ? stored.replace(/\r?\n/g, '<br>') : stored;
}

/** Text whose pictures (kept only here) are their names: what other apps can show of them. */
const withImageNames = (text: string): string => text.replace(imageLinkPattern(), (_link, written: string) => imageNameAndWidth(written).name || 'image');

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A cell's value for apps that read HTML in names (Workflowy): formatting kept, page links as links. Text with
 * neither is given as it is (most outliners read names as plain text).
 */
export function htmlForOtherApps(value: string): string {
  const text = withImageNames(value);
  const formatted = canFormat() && hasFormatting(text);
  if (!formatted && !urlLinkPattern().test(text)) return text;
  return (formatted ? sanitizeFormatting(text) : escapeText(text))
    .replace(urlLinkPattern(), (_link, title: string, address: string) => `<a href="${address.replace(/"/g, '%22')}">${title || address}</a>`);
}

const MARKDOWN_MARKS: Record<string, [string, string]> = {
  B: ['**', '**'], STRONG: ['**', '**'], I: ['*', '*'], EM: ['*', '*'], S: ['~~', '~~'],
  // Markdown has none of its own for these; it allows the tags.
  U: ['<u>', '</u>'], MARK: ['<mark>', '</mark>'],
};

/** A cell's value as Markdown: formatting as its signs (Markdown typed in the cell, and page links, are it already). */
export function markdownText(value: string): string {
  const text = withImageNames(value);
  if (!canFormat() || !hasFormatting(text)) return text;
  const render = (node: Node): string => {
    if (node instanceof Text) return node.data;
    if (node.nodeName === 'BR') return '\n';
    const inner = [...node.childNodes].map(render).join('');
    const marks = node instanceof HTMLSpanElement ? [`<span class="${node.className}">`, '</span>'] : MARKDOWN_MARKS[node.nodeName];
    // Signs touch the words ("**a** b", not "**a **b"), else they are not read as formatting.
    const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner) ?? ['', '', inner, ''];
    return marks && words ? `${before}${marks[0]}${words}${marks[1]}${after}` : inner;
  };
  return render(formattedContent(text));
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
  return [...text.matchAll(imageLinkPattern())].map((match) => imageNameAndWidth(match[1]).name || 'image').join(', ');
}
