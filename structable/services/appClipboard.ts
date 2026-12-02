import { BehaviorSubject } from 'rxjs';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';

/**
 * Nodes copied or cut in the app, to paste inside another node. Kept on this device (survives a reload, works
 * offline) and shared by its tabs. The system clipboard only gets the nodes' names as text.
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
};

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
