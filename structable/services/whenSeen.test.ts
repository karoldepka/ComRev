import { Subject } from 'rxjs';
import { expect, it } from 'vitest';
import { whenSeen } from './whenSeen';

it('waits with what comes while the page is hidden, and then passes on only the last of it', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const show = (state: DocumentVisibilityState) => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')); };
  const reasons$ = new Subject<string>();
  const passed: string[] = [];
  reasons$.pipe(whenSeen(page as unknown as Document)).subscribe((reason) => passed.push(reason));
  reasons$.next('in front');
  expect(passed).toEqual(['in front']);
  show('hidden');
  reasons$.next('behind');
  reasons$.next('behind, later');
  expect(passed).toEqual(['in front']);
  show('visible');
  expect(passed).toEqual(['in front', 'behind, later']);
  show('hidden');
  show('visible');
  expect(passed).toHaveLength(2);
});
