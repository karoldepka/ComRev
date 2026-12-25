import DOMPurify from 'dompurify';
import { Marked, type Tokens } from 'marked';
import { FILE_LINK_PREFIX, fileUrl } from '../services/fileStore';
import { urlPreviewElement } from './embeddedCells';
import { boardCellElement } from './boardCellElements';
import { BOARD_LINK_PREFIX, NEW_DRAWING_NAME } from '../services/boardCells';
import { imageResizeHandle } from './imageResizing';
import { imageNameAndWidth, showImageWidth } from './imageSize';

/**
 * Markdown in cell text (names, values): shown formatted, kept and edited as typed (the cell holds the Markdown
 * source, as in Obsidian; copying copies the source). Only text that looks like Markdown is parsed, so plain
 * values (ids, numbers, snake_case names) are never touched. Rendered HTML passes the same sanitizer as rich text.
 */

/** Signs of Markdown: emphasis, code, links, or a line starting a heading, list or quote. */
const MARKDOWN_SIGNS = [
  /(\*\*|__|~~)\S(.*?\S)?\1/, // **bold**, __bold__, ~~strike~~
  /(^|[\s(])[*_]\S([^*_]*\S)?[*_](?=$|[\s).,;:!?])/, // *italic*, _italic_ (not snake_case)
  /`[^`\n]+`/, // `code`
  /\[[^\]\n]+\]\([^)\s]+\)/, // [text](url)
  /!\[[^\]\n]*\]\([^)\s]+\)/, // ![image](url)
  /^ {0,3}(#{1,6} |[-*+] |\d+[.)] |> )/m, // # heading, - item, 1. item, > quote
];

export function looksLikeMarkdown(text: string): boolean {
  return MARKDOWN_SIGNS.some((sign) => sign.test(text));
}

/** A safe inline image for a locally stored file reference. */
export function fileImageLink(written: string, id: string, interactive = true): HTMLElement {
  const { name, width } = imageNameAndWidth(written);
  const src = fileUrl({ id });
  const image = document.createElement('img');
  image.className = 'media-preview-image markdown-image';
  image.src = src;
  image.alt = name;
  image.dataset.fileId = id;
  showImageWidth(image, width);
  image.loading = 'lazy';
  image.decoding = 'async';
  if (!interactive) return image;
  const link = document.createElement('a');
  link.className = 'markdown-image-link';
  link.href = src;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.append(image, imageResizeHandle());
  return link;
}

const MARKDOWN_TAGS = [
  'b', 'strong', 'i', 'em', 'u', 's', 'mark', 'del', 'br', 'code', 'pre', 'a', 'p',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'hr', 'input', 'img',
];

/** Links open in a new tab, never `javascript:` (DOMPurify drops those); task-list boxes are read-only. */
function sanitize(html: string, interactive: boolean): string {
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: MARKDOWN_TAGS,
    ALLOWED_ATTR: ['href', 'title', 'type', 'checked', 'disabled', 'src', 'alt'],
    RETURN_DOM_FRAGMENT: true,
  });
  clean.querySelectorAll('a').forEach((link) => {
    // A named link to a page ([title](https://…)) shows as the page's preview (UrlPreviewCell).
    const href = link.getAttribute('href') ?? '';
    const title = link.textContent ?? '';
    if (/^https?:\/\//i.test(href) && title !== href && !link.querySelector('img')) {
      link.replaceWith(urlPreviewElement(title, href, interactive));
      return;
    }
    if (interactive) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    } else {
      link.replaceWith(...Array.from(link.childNodes));
    }
  });
  // A drawing in a cell: the picture of its board, opened to draw on.
  clean.querySelectorAll('img').forEach((image) => {
    const boardId = (image.getAttribute('src') ?? '').slice(BOARD_LINK_PREFIX.length);
    if (!image.getAttribute('src')?.startsWith(BOARD_LINK_PREFIX) || !/^[A-Za-z0-9_-]+$/.test(boardId)) return;
    image.replaceWith(boardCellElement(image.getAttribute('alt') || NEW_DRAWING_NAME, boardId, interactive));
  });
  // An image pasted into a cell: its file (the copy on this device until uploaded, then the server's).
  clean.querySelectorAll('img:not(.url-preview-image):not(.board-cell-picture)').forEach((image) => {
    const source = image.getAttribute('src') ?? '';
    const fileId = source.startsWith(FILE_LINK_PREFIX) ? source.slice(FILE_LINK_PREFIX.length) : undefined;
    const resolvedSource = fileId ? fileUrl({ id: fileId }) : source;
    const { name, width } = imageNameAndWidth(image.getAttribute('alt') ?? '');
    image.setAttribute('alt', name);
    showImageWidth(image as HTMLImageElement, width);
    if (fileId) image.setAttribute('data-file-id', fileId);
    image.setAttribute('src', resolvedSource);
    image.setAttribute('class', 'media-preview-image markdown-image');
    image.setAttribute('loading', 'lazy');
    image.setAttribute('decoding', 'async');
    if (interactive && !image.closest('a')) {
      const link = document.createElement('a');
      link.className = 'markdown-image-link';
      link.href = resolvedSource;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      image.replaceWith(link);
      link.append(image);
      if (fileId) link.append(imageResizeHandle());
    }
  });
  clean.querySelectorAll('input').forEach((box) => {
    if (box.getAttribute('type') === 'checkbox') box.setAttribute('disabled', '');
    else box.remove();
  });
  const holder = document.createElement('div');
  holder.append(clean);
  return holder.innerHTML;
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** HTML typed in a cell is text, shown as typed (as everywhere in cells), never markup. */
const markdown = new Marked({
  gfm: true,
  breaks: true,
  async: false,
  renderer: { html: (token: Tokens.HTML | Tokens.Tag) => escapeHtml(token.text) },
});

/** One line stays inline (no paragraph); several lines may hold lists, headings, quotes. Line breaks are kept. */
export function renderMarkdown(text: string, options: { interactive?: boolean } = {}): string {
  const html = text.includes('\n') ? markdown.parse(text) : markdown.parseInline(text);
  return sanitize(html as string, options.interactive ?? true);
}

/** The words of Markdown text, for titles, search and history (no `**`, no link targets). */
export function markdownWords(text: string): string {
  const html = renderMarkdown(text).replace(/<\/(p|li|h[1-6]|blockquote)>|<br\s*\/?>/gi, ' ');
  return (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? text).replace(/\s+/g, ' ').trim();
}
