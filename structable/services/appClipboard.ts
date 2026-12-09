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

const escapeHtml = (text: string): string =>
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

/** The nodes inside pasted HTML, or null when it is not from this app (or is damaged: logged). */
export function clipboardFromHtml(html: string): NodeClipboard | null {
  if (!html.includes(HTML_ATTRIBUTE)) return null;
  const carrier = new DOMParser().parseFromString(html, 'text/html').querySelector(`[${HTML_ATTRIBUTE}]`);
  try {
    const value: unknown = JSON.parse(carrier?.getAttribute(HTML_ATTRIBUTE) ?? '');
    if (isNodeClipboard(value)) return value;
    logger.warn({ html: html.slice(0, 200) }, 'clipboard: pasted nodes have an unexpected shape; ignored');
  } catch (error) {
    logger.warn({ error: String(error), html: html.slice(0, 200) }, 'clipboard: could not read the pasted nodes');
  }
  return null;
}

export type ClipboardContent = { clipboard: NodeClipboard; titles: string[] };

/**
 * Put the nodes on the system clipboard. Called right away in the key press / click (browsers allow writing
 * only then) while `content` may still be loading (a subtree on another page).
 */
export function writeSystemClipboard(content: Promise<ClipboardContent>): void {
  const textOnly = (reason: unknown) => {
    logger.warn({ error: String(reason) }, 'clipboard: could not put the nodes on the system clipboard; names only (pasting in another browser will not work)');
    content
      .then(({ titles }) => navigator.clipboard?.writeText(titles.join('\n')))
      .catch((error: unknown) => logger.warn({ error: String(error) }, 'clipboard: could not put the node names on the system clipboard'));
  };
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    textOnly('this browser cannot write HTML to the clipboard');
    return;
  }
  const blob = (type: string, render: (value: ClipboardContent) => string) =>
    content.then((value) => new Blob([render(value)], { type }));
  try {
    const item = new ClipboardItem({
      'text/html': blob('text/html', ({ clipboard, titles }) => clipboardHtml(clipboard, titles)),
      'text/plain': blob('text/plain', ({ titles }) => titles.join('\n')),
    });
    navigator.clipboard.write([item]).catch(textOnly);
  } catch (error) {
    textOnly(error);
  }
}

/** Same text, ignoring how line ends are written (the system may turn \n into \r\n). */
export const sameClipboardText = (a: string, b: string): boolean =>
  a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

/** Names of the copied nodes (the roots), in order. */
export function clipboardTitles(clipboard: NodeClipboard, titleOf: (row: DataRow) => string): string[] {
  const byId = new Map(clipboard.nodes.map((node) => [String(node['id'] ?? ''), node]));
  return clipboard.rootIds.map((id) => byId.get(id)).filter((node): node is DataRow => Boolean(node)).map(titleOf);
}
