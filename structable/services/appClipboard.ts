import { BehaviorSubject } from 'rxjs';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';

/**
 * Nodes copied or cut in the app, to paste inside another node. Kept on this device (survives a reload, works
 * offline) and shared by its tabs; the system clipboard gets them too (as HTML carrying the nodes, plus their
 * names as text), so pasting also works in another window, browser or deployment of the app.
 */
export type NodeClipboard = {
  mode: 'copy' | 'cut';
  /** Table (view) the nodes were taken from. */
  tableId: string;
  /** The copied nodes themselves, in order. */
  rootIds: string[];
  /** Those nodes and everything under them, as they were when copied. */
  nodes: DataRow[];
  when: number;
  /** Notes on the nodes, by node id (an outline pasted from another app). */
  notes?: Record<string, string>;
  /** Cut nodes: the parents each had when cut (as far as known), to tell when it was pasted elsewhere. */
  parentIdsAtCut?: Record<string, string[]>;
};

const PARENT_CHILD_FIELD = 'parent_child';
const childIds = (row: DataRow): string[] => {
  const value = row[PARENT_CHILD_FIELD];
  return Array.isArray(value) ? value.map(String) : [];
};

/** The parents of each of `nodeIds` among `rows`. */
export function parentIdsOf(rows: DataRow[], nodeIds: string[]): Record<string, string[]> {
  const wanted = new Set(nodeIds);
  const parents: Record<string, string[]> = Object.fromEntries(nodeIds.map((id) => [id, []]));
  for (const row of rows) {
    for (const childId of childIds(row)) if (wanted.has(childId)) parents[childId].push(String(row['id'] ?? ''));
  }
  return parents;
}

/**
 * Whether a cut was pasted already (by this or another tab, browser or device): a cut node is under a parent it
 * did not have when cut. Then it is no longer waiting to be moved (and no longer shown muted).
 */
export function cutWasPasted(clipboard: NodeClipboard, rows: DataRow[]): boolean {
  if (clipboard.mode !== 'cut' || !clipboard.parentIdsAtCut) return false;
  const now = parentIdsOf(rows, clipboard.rootIds);
  return clipboard.rootIds.some((id) => {
    const before = new Set(clipboard.parentIdsAtCut?.[id] ?? []);
    return now[id].some((parentId) => !before.has(parentId));
  });
}

const STORAGE_KEY = 'structable.appClipboard';

function load(): NodeClipboard | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as NodeClipboard) : null;
  } catch (error) {
    logger.warn({ error: String(error) }, 'app clipboard: could not read the saved clipboard');
    return null;
  }
}

export const appClipboard$ = new BehaviorSubject<NodeClipboard | null>(typeof window === 'undefined' ? null : load());

export function setAppClipboard(value: NodeClipboard | null): void {
  appClipboard$.next(value);
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    logger.warn({ error: String(error) }, 'app clipboard: could not save the clipboard (kept for this tab only)');
  }
}

// Another tab copied or pasted: follow it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) appClipboard$.next(load());
  });
}

// ── System clipboard: the nodes travel inside the HTML, the names as text ─────

/** Attribute of the HTML list that carries the clipboard (JSON); other apps paste just the list of names. */
const HTML_ATTRIBUTE = 'data-structable-nodes';

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The clipboard as HTML: a list of the copied nodes' names carrying the nodes themselves. */
export function clipboardHtml(clipboard: NodeClipboard, titles: string[]): string {
  const items = titles.map((title) => `<li>${escapeHtml(title)}</li>`).join('');
  return `<ul ${HTML_ATTRIBUTE}="${escapeHtml(JSON.stringify(clipboard))}">${items}</ul>`;
}

const isNodeClipboard = (value: unknown): value is NodeClipboard => {
  const candidate = value as Partial<NodeClipboard> | null;
  return Boolean(candidate)
    && (candidate!.mode === 'copy' || candidate!.mode === 'cut')
    && typeof candidate!.tableId === 'string'
    && Array.isArray(candidate!.rootIds)
    && Array.isArray(candidate!.nodes);
};

/** What pasted HTML carries (as JSON) in `attribute`, or null when it is not from this app (or is damaged: logged). */
export function carriedInHtml<T>(html: string, attribute: string, isExpected: (value: unknown) => value is T): T | null {
  if (!html.includes(attribute)) return null;
  const carrier = new DOMParser().parseFromString(html, 'text/html').querySelector(`[${attribute}]`);
  try {
    const value: unknown = JSON.parse(carrier?.getAttribute(attribute) ?? '');
    if (isExpected(value)) return value;
    logger.warn({ html: html.slice(0, 200) }, 'clipboard: what was pasted has an unexpected shape; ignored');
  } catch (error) {
    logger.warn({ error: String(error), html: html.slice(0, 200) }, 'clipboard: could not read what was pasted');
  }
  return null;
}

/** The nodes inside pasted HTML, or null when it has none. */
export const clipboardFromHtml = (html: string): NodeClipboard | null => carriedInHtml(html, HTML_ATTRIBUTE, isNodeClipboard);

/**
 * HTML and its plain text on the system clipboard; only the text when the browser refuses HTML. Called right away
 * in the key press / click (browsers allow writing only then) while `content` may still be loading. Rejects when
 * nothing could be written.
 */
export async function writeHtmlAndText(content: Promise<{ html: string; text: string }>): Promise<void> {
  if (!navigator.clipboard) throw new Error('this browser gives no access to the clipboard here (it needs https)');
  const blob = (type: string, pick: 'html' | 'text') => content.then((value) => new Blob([value[pick]], { type }));
  try {
    if (typeof ClipboardItem === 'undefined') throw new Error('this browser cannot write HTML to the clipboard');
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob('text/html', 'html'), 'text/plain': blob('text/plain', 'text') })]);
  } catch (error) {
    logger.warn({ error: String(error) }, 'clipboard: could not write HTML; plain text only');
    await navigator.clipboard.writeText((await content).text);
  }
}

export type ClipboardContent = { clipboard: NodeClipboard; titles: string[] };

/** Put the nodes on the system clipboard (`content` may still be loading: a subtree on another page). */
export function writeSystemClipboard(content: Promise<ClipboardContent>): void {
  writeHtmlAndText(content.then(({ clipboard, titles }) => ({ html: clipboardHtml(clipboard, titles), text: titles.join('\n') })))
    .catch((error: unknown) => logger.warn({ error: String(error) }, 'clipboard: could not put the nodes on the system clipboard'));
}

/** Same text, ignoring how line ends are written (the system may turn \n into \r\n). */
export const sameClipboardText = (a: string, b: string): boolean =>
  a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

/** Names of the copied nodes (the roots), in order. */
export function clipboardTitles(clipboard: NodeClipboard, titleOf: (row: DataRow) => string): string[] {
  const byId = new Map(clipboard.nodes.map((node) => [String(node['id'] ?? ''), node]));
  return clipboard.rootIds.map((id) => byId.get(id)).filter((node): node is DataRow => Boolean(node)).map(titleOf);
}
