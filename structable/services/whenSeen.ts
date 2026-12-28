import { filter, fromEvent, map, of, switchMap, take, type OperatorFunction } from 'rxjs';

/**
 * Passes values on while the page is seen; one that comes while it is hidden (another tab is in front), when it is seen
 * again, only the last of them. For reading things again: ten tabs in the background need not ask the server for
 * everything at the moment the one in front does.
 */
export function whenSeen<T>(page: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document): OperatorFunction<T, T> {
  const isSeen = () => page.visibilityState !== 'hidden';
  return switchMap((value: T) => (isSeen() ? of(value) : fromEvent(page, 'visibilitychange').pipe(filter(isSeen), take(1), map(() => value))));
}
