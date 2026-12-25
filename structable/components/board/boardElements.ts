import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { BoardItem, BoardItemFields } from '../../services/boards';
import { tablePath } from '../../services/nodeAddress';

/** The board's border: drawn here (around what is on it, growing with it), never saved. */
export const BORDER_ELEMENT_ID = 'board_border';
/** Room between the border and what is drawn; and the least the border spans (a new board's empty area). */
const BORDER_PADDING = 240;
const MIN_BORDER = { x: -500, y: -300, width: 1000, height: 600 };

/** Element fields kept in cells of their own (where it sits), or Excalidraw's own bookkeeping: not in the look. */
/** Kept apart (own cells), or this page's own: `index` is Excalidraw's stacking key (the order is the board's list, see boardOrder.ts). */
const NOT_IN_LOOK = new Set(['x', 'y', 'width', 'height', 'version', 'versionNonce', 'updated', 'isDeleted', 'index']);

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

/** The name given to an element (Layers, the table): a frame's own, else the one kept in its custom data. */
function givenName(element: ExcalidrawElement): string {
  const frameName = element.type === 'frame' || element.type === 'magicframe' ? element.name : null;
  const customName = (element.customData as { name?: unknown } | undefined)?.name;
  return (frameName ?? (typeof customName === 'string' ? customName : '')).trim();
}

/**
 * What the tree table and the Layers panel call an element: its text, else the name given to it, else what it
 * shows, else its kind ("Rectangle").
 */
export function elementName(element: ExcalidrawElement, origin = typeof window === 'undefined' ? '' : window.location.origin): string {
  const text = element.type === 'text' ? element.text.trim() : '';
  if (text) return text;
  const given = givenName(element);
  if (given) return given;
  const target = element.type === 'embeddable' ? ownLinkTarget(element.link, origin) : null;
  if (target) return target.nodeId ? 'Placed node' : 'Placed table';
  return element.type.charAt(0).toUpperCase() + element.type.slice(1);
}

/** The element with this name given to it (a frame's own name, else kept in its custom data). */
export function withName<T extends ExcalidrawElement>(element: T, name: string): T {
  if (element.type === 'frame' || element.type === 'magicframe') return { ...element, name };
  return { ...element, customData: { ...element.customData, name } };
}

/** A drawn element as a board item's fields. */
export function fieldsOfElement(element: ExcalidrawElement, origin: string): BoardItemFields {
  const look: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(element)) if (!NOT_IN_LOOK.has(key)) look[key] = value;
  const target = element.type === 'embeddable' ? ownLinkTarget(element.link, origin) : null;
  return {
    name: elementName(element, origin),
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
  const look = lookWithName(item);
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
    // Its stacking key is this page's (looks saved earlier carry one too): its place in the order stays as it is.
    index: previous?.index ?? null,
    isDeleted: false,
    version: (previous?.version ?? 0) + 1,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
    updated: Date.now(),
  } as Element;
}

/** An item's look with its name (as given in the table) as the element's: a frame's own name, else in custom data; a text is named by what it says. */
function lookWithName(item: BoardItem): Record<string, unknown> {
  const type = item.look['type'];
  if (!item.name || type === 'text') return item.look;
  // Its own name already (an unnamed rectangle is "Rectangle"): the look stays as stored, so showing it changes nothing.
  if (typeof type === 'string' && elementName(item.look as unknown as ExcalidrawElement) === item.name) return item.look;
  if (type === 'frame' || type === 'magicframe') return { ...item.look, name: item.name };
  return { ...item.look, customData: { ...(item.look['customData'] as object | undefined), name: item.name } };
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
