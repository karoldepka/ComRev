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

const FORMAT_TAGS = ['b', 'strong', 'i', 'em', 'u', 's', 'br'];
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

/** Put a cell's value into an editor: formatted text as formatting, anything else as typed; images as thumbnails. */
export function fillEditor(editor: HTMLElement, value: string): void {
  if (hasFormatting(value)) editor.innerHTML = sanitizeFormatting(value);
  else editor.textContent = value;
  showEmbeddedCells(editor);
}

/** The words only (titles, menus, search, toasts): formatting tags and Markdown signs removed, entities decoded. */
export function plainText(text: string): string {
  if (!canFormat()) return text;
  if (!hasFormatting(text)) return settings$.value.markdown && looksLikeMarkdown(text) ? markdownWords(text) : text;
  const html = sanitizeFormatting(text).replace(/<br\s*\/?>/gi, ' ');
  const words = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
  return words.replace(urlLinkPattern(), (_link, title: string) => title);
}
