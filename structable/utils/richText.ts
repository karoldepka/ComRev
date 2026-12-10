import DOMPurify from 'dompurify';
import { settings$ } from '../services/settings';
import { looksLikeMarkdown, markdownWords } from './markdown';
import { showEditorImages, withImageLinks } from './editorImages';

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

/** What a cell editor holds, as the cell's value: formatted HTML, or plain text when nothing is formatted. */
export function editorValue(editor: HTMLElement): string {
  const content = withImageLinks(editor);
  const html = sanitizeFormatting(content.innerHTML);
  return hasFormatting(html) ? html : content.textContent ?? '';
}

/** Put a cell's value into an editor: formatted text as formatting, anything else as typed; images as thumbnails. */
export function fillEditor(editor: HTMLElement, value: string): void {
  if (hasFormatting(value)) editor.innerHTML = sanitizeFormatting(value);
  else editor.textContent = value;
  showEditorImages(editor);
}

/** The words only (titles, menus, search, toasts): formatting tags and Markdown signs removed, entities decoded. */
export function plainText(text: string): string {
  if (!canFormat()) return text;
  if (!hasFormatting(text)) return settings$.value.markdown && looksLikeMarkdown(text) ? markdownWords(text) : text;
  const html = sanitizeFormatting(text).replace(/<br\s*\/?>/gi, ' ');
  return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
}
