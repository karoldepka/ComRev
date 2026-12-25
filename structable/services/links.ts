/**
 * The links this device opened: ids of tables and nodes. What is open to anyone with the link is in nobody's lists,
 * and nobody without the link hears of it; so every request shows the server which links it has (in a header, see
 * sync_model's access/links.rs). Kept per person, for all tabs; also when what a link is to is closed, to hear of it
 * when it opens again.
 */
import { fromEvent, map, merge, Subject, type Observable } from 'rxjs';
import { distinctUntilChanged, filter } from 'rxjs/operators';
import { session$ } from './auth';
import { isLinksKey, localStore } from './localStore';
import { nodeOfAddress } from './nodeAddress';

export const LINKS_HEADER = 'x-structable-links';
/** The longest unused go first (the server looks at 64). */
const MOST_LINKS = 50;

const shownHere$ = new Subject<void>();

const person = (): string => session$.value?.user.id ?? 'visitor';

/** As the header has them: ids, percent-encoded, with commas between them; empty: none. */
export const linksHeader = (): string => localStore.getLinks(person()).map(encodeURIComponent).join(',');

/** From now on requests show links to these. Returns whether one of them is new: what it opens can be read now. */
export function showLinks(ids: readonly string[]): boolean {
  const known = localStore.getLinks(person());
  const added = [...new Set(ids)].filter((id) => id && !known.includes(id));
  if (added.length === 0) return false;
  localStore.setLinks(person(), [...known, ...added].slice(-MOST_LINKS));
  shownHere$.next();
  return true;
}

/** What the page's address links to: the table, and the node in it. */
export const showAddress = (tableId: string, { pathname, search }: Pick<Location, 'pathname' | 'search'>): boolean =>
  showLinks([tableId, nodeOfAddress(pathname, search) ?? '']);

/** The header whenever it changes: a link opened in this tab or another one, someone else signed in. */
export function linksHeader$(): Observable<string> {
  const otherTab$ = fromEvent<StorageEvent>(window, 'storage').pipe(filter((event) => event.key === null || isLinksKey(event.key)));
  return merge(session$, shownHere$, otherTab$).pipe(map(linksHeader), distinctUntilChanged());
}
