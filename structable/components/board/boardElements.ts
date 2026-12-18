import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { BoardItem, BoardItemFields } from '../../services/boards';
import { tablePath } from '../../services/nodeAddress';

/** The board's border: drawn here (around what is on it, growing with it), never saved. */
export const BORDER_ELEMENT_ID = 'board_border';
/** Room between the border and what is drawn; and the least the border spans (a new board's empty area). */
const BORDER_PADDING = 240;
const MIN_BORDER = { x: -800, y: -500, width: 1600, height: 1000 };

/** Element fields kept in cells of their own (where it sits), or Excalidraw's own bookkeeping: not in the look. */
const NOT_IN_LOOK = new Set(['x', 'y', 'width', 'height', 'version', 'versionNonce', 'updated', 'isDeleted']);

type Element = ExcalidrawElement & Record<string, unknown>;

/** Where a link of this app points: a node shown zoomed in its table, or a whole table. */
export function ownLinkTarget(link: string | null | undefined, origin: string): { tableId: string; nodeId: string | null } | null {
  if (!link) return null;
  let url: URL;
  try {
    url = new URL(link, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const [page, tableId, nodeId] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (page !== 't' || !tableId || nodeId === 'columns') return null;
  // A cell link (#row--column) shows its row.
  const rowOfHash = url.hash ? decodeURIComponent(url.hash.slice(1)).split('--')[0] || null : null;
  return { tableId, nodeId: nodeId ?? rowOfHash };
}

/** The address a placed node or table is shown from on the board: its tree table, bare (no menus). */
export function embedAddress(tableId: string, nodeId: string | null): string {
  return `${tablePath(tableId)}${nodeId ? `/${encodeURIComponent(nodeId)}` : ''}?embed=1`;
}

/** What the tree table calls an item: its text, else what it shows, else its kind ("Rectangle"). */
function nameOf(element: Element, target: ReturnType<typeof ownLinkTarget>): string {
  const text = typeof element['text'] === 'string' ? element['text'].trim() : '';
  if (text) return text;
  if (target) return target.nodeId ? 'Placed node' : 'Placed table';
  return element.type.charAt(0).toUpperCase() + element.type.slice(1);
}

/** A drawn element as a board item's fields. */
export function fieldsOfElement(element: ExcalidrawElement, origin: string): BoardItemFields {
  const look: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(element)) if (!NOT_IN_LOOK.has(key)) look[key] = value;
  const target = element.type === 'embeddable' ? ownLinkTarget(element.link, origin) : null;
  return {
    name: nameOf(element as Element, target),
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
    look,
    nodeId: target?.nodeId ?? null,
    tableId: target ? target.tableId : null,
  };
}

/** A board item as an element to draw (its look, where it sits); `previous` (this tab's copy) keeps its version going. */
export function elementOfItem(item: BoardItem, previous?: ExcalidrawElement): Element {
  const look = item.look;
  const link = item.tableId ? embedAddress(item.tableId, item.nodeId) : (look['link'] as string | null | undefined) ?? null;
  return {
    ...look,
    // An item made in the table (not drawn) has no look yet: a plain note-like rectangle with its name.
    type: (look['type'] as ExcalidrawElement['type'] | undefined) ?? (item.tableId ? 'embeddable' : 'rectangle'),
    id: typeof look['id'] === 'string' ? look['id'] : item.id,
    x: item.x,
    y: item.y,
    width: item.width || 200,
    height: item.height || 120,
    link,
    isDeleted: false,
    version: (previous?.version ?? 0) + 1,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
    updated: Date.now(),
  } as Element;
}

/** The border around what is drawn (`bounds`: minX, minY, maxX, maxY), at least the empty board's area. */
export function borderRectangle(bounds: readonly [number, number, number, number] | null): { x: number; y: number; width: number; height: number } {
  if (!bounds) return MIN_BORDER;
  const minX = Math.min(MIN_BORDER.x, bounds[0] - BORDER_PADDING);
  const minY = Math.min(MIN_BORDER.y, bounds[1] - BORDER_PADDING);
  const maxX = Math.max(MIN_BORDER.x + MIN_BORDER.width, bounds[2] + BORDER_PADDING);
  const maxY = Math.max(MIN_BORDER.y + MIN_BORDER.height, bounds[3] + BORDER_PADDING);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
