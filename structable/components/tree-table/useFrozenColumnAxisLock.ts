import { useEffect, type RefObject } from 'react';

/** How long scrolling must be quiet after the finger lifts before the fling counts as over. */
const QUIET_MS = 200;

/**
 * A swipe that starts on a frozen column scrolls only up/down, its fling included. CSS `touch-action: pan-y`
 * covers the drag, but browsers may still drift sideways while the fling coasts, sliding the other columns
 * under the frozen one. The horizontal position is held from touch start until scrolling goes quiet.
 */
export function useFrozenColumnAxisLock(scrollerRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    // On the document (capture): the table's scroller is not rendered yet while the first page loads,
    // and may be re-created; each event is checked against the scroller of that moment.
    let lockedLeft: number | null = null;
    let touching = false;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleRelease = () => {
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => { lockedLeft = null; }, QUIET_MS);
    };
    const onTouchStart = (event: TouchEvent) => {
      const scroller = scrollerRef.current;
      const target = event.target instanceof Element ? event.target : null;
      if (!scroller || !target || !scroller.contains(target)) return;
      touching = true;
      clearTimeout(releaseTimer);
      lockedLeft = target.closest('.sticky-col') ? scroller.scrollLeft : null;
    };
    const onTouchEnd = () => {
      if (!touching) return;
      touching = false;
      if (lockedLeft !== null) scheduleRelease();
    };
    const onScroll = (event: Event) => {
      const scroller = scrollerRef.current;
      if (lockedLeft === null || !scroller || event.target !== scroller) return;
      if (Math.abs(scroller.scrollLeft - lockedLeft) > 0.5) scroller.scrollLeft = lockedLeft;
      // The fling keeps scrolling after the finger lifts: stay locked until it goes quiet.
      if (!touching) scheduleRelease();
    };

    const options = { capture: true, passive: true };
    document.addEventListener('touchstart', onTouchStart, options);
    document.addEventListener('touchend', onTouchEnd, options);
    document.addEventListener('touchcancel', onTouchEnd, options);
    document.addEventListener('scroll', onScroll, options);
    return () => {
      clearTimeout(releaseTimer);
      document.removeEventListener('touchstart', onTouchStart, options);
      document.removeEventListener('touchend', onTouchEnd, options);
      document.removeEventListener('touchcancel', onTouchEnd, options);
      document.removeEventListener('scroll', onScroll, options);
    };
  }, [scrollerRef]);
}
