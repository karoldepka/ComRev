import { distinctUntilChanged, map, startWith, switchMap, timer, type Observable } from 'rxjs';

/** The server says something at least every 20 s (its heartbeat), to one tab for all: two missed, and it is not there. */
const SILENCE_MS = 45_000;

/** Whether the server can be heard, from everything heard from it. A page that has just opened gives it time to speak. */
export function liveness(heard$: Observable<unknown>): Observable<boolean> {
  return heard$.pipe(
    startWith(undefined),
    switchMap(() => timer(SILENCE_MS).pipe(map(() => false), startWith(true))),
    distinctUntilChanged(),
  );
}
