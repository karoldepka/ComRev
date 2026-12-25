import { STYLE_TAG } from './textStyles';

/**
 * Cell text with formatting is HTML of these tags and the text styles' spans; text without any is plain text (a "<"
 * typed in it is never read as markup). Shown and edited by utils/richText.ts.
 */
export const FORMAT_TAGS = ['b', 'strong', 'i', 'em', 'u', 's', 'mark', 'br'];
const HAS_FORMATTING = new RegExp(`<\\/?(${FORMAT_TAGS.join('|')})\\b[^>]*>|${STYLE_TAG}`, 'i');

/** The string carries formatting tags (so it is HTML, shown formatted). */
export const hasFormatting = (text: string): boolean => HAS_FORMATTING.test(text);

const LINE_BREAK = /<br\s*\/?>/gi;
const TAG = new RegExp(`</?(?:${[...FORMAT_TAGS, 'span'].join('|')})\\b[^>]*>`, 'gi');
/** `[title](address)` of a page, `![name](files/<id>)` of a picture. */
const LINK = /!?\[([^[\]]*)\]\([^()\s]+\)/g;

/** Written by the browser for the characters HTML has a use for. */
const decoded = (html: string): string =>
  html.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * The words of a cell's text as people read them, for the filters: without formatting tags, line breaks as spaces.
 * Quick (thousands of rows are filtered while typing), and the same as the databases' `plain_words`
 * (backend_rs/src/store/pg_schema.rs), so a device and the server keep the same rows; both are tested on
 * sync_model/cases/plain_words.json. A text with links has a second line, where each link is its title only: it is
 * found by its address, and as part of its sentence.
 */
export function plainWords(text: string): string {
  const unformatted = hasFormatting(text) ? decoded(text.replace(LINE_BREAK, ' ').replace(TAG, '')) : text;
  const words = unformatted.replace(/[\n\r\t\u00A0]/g, ' ');
  return words.includes('](') ? `${words}\n${words.replace(LINK, '$1')}` : words;
}
