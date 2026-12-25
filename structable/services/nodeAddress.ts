/**
 * Addresses of the pages that show a table. A node is inside its table, so its address is too:
 *   /t/<table>            a table               /t/<table>/<node>            zoomed into a node
 *   /t/<table>/columns    its columns           /t/<table>/columns/<node>    zoomed into a group of them
 *   /tables (and /)       the list of tables    /tables/<node>
 * A cell is the page's hash (#<row>--<column>).
 */
const COLUMNS_PAGE = 'columns';
const TABLES_ID = 'tables';
const TABLES_PAGE = `/${TABLES_ID}`;

/** The node as a query (`?node=<id>`): how it was written before; still opened, and kept for an id the path can't hold. */
export const NODE_PARAM = 'node';

const segmentsOf = (path: string): string[] => path.split('/').filter(Boolean);

/** How many segments name the page itself (what follows is the node). */
function pageLength(segments: string[]): number {
  if (segments[0] === 't') return segments[2] === COLUMNS_PAGE ? 3 : 2;
  return 1;
}

/** What the page at an address shows. */
export type ShownPage = { kind: 'table' | 'columns' | 'board'; id: string } | { kind: 'new-board' };

/** The page of an address (`/b/<board>`: a whiteboard, `/b`: a new one); null: none of these. */
export function pageAt(path: string): ShownPage | null {
  const [page, id, part] = segmentsOf(path).map(decodeURIComponent);
  if (!page || page === TABLES_ID) return { kind: 'table', id: TABLES_ID };
  if (page === 'b') return id ? { kind: 'board', id } : { kind: 'new-board' };
  if (page !== 't' || !id) return null;
  return { kind: part === COLUMNS_PAGE ? 'columns' : 'table', id };
}

/** The page without the node: `/t/<table>/<node>` → `/t/<table>`. */
export function pagePath(path: string): string {
  const segments = segmentsOf(path);
  return `/${segments.slice(0, pageLength(segments)).join('/')}`;
}

/** The node a page is zoomed into, if any. */
export function nodeOfAddress(path: string, search: string): string | null {
  const segments = segmentsOf(path);
  const node = segments[pageLength(segments)];
  return node ? decodeURIComponent(node) : new URLSearchParams(search).get(NODE_PARAM) || null;
}

/** `page` (a path, with or without a node) zoomed into `nodeId`; null: not zoomed. */
export function nodeAddress(page: string, nodeId: string | null): string {
  const base = pagePath(page);
  if (!nodeId) return base;
  // A node whose id is "columns" would be the table's columns page.
  if (nodeId === COLUMNS_PAGE && segmentsOf(base).length === 2) return `${base}?${NODE_PARAM}=${nodeId}`;
  return `${base === '/' ? TABLES_PAGE : base}/${encodeURIComponent(nodeId)}`;
}

export const tablePath = (tableId: string): string => `/t/${encodeURIComponent(tableId)}`;

/** Address of an item: its table, zoomed into it. */
export const itemHref = (tableId: string, rowId: string): string => nodeAddress(tablePath(tableId), rowId);

/** The slideshow's node (`?slide=<id>`): the page opens the slideshow there (a reload, a bookmark, a shared link). */
export const SLIDE_PARAM = 'slide';

export const slideOfSearch = (search: string): string | null => new URLSearchParams(search).get(SLIDE_PARAM) || null;

/** `search` with the slideshow at `rowId` (null: none), the rest of it kept. */
export function searchWithSlide(search: string, rowId: string | null): string {
  const params = new URLSearchParams(search);
  if (rowId) params.set(SLIDE_PARAM, rowId);
  else params.delete(SLIDE_PARAM);
  const query = params.toString();
  return query ? `?${query}` : '';
}
