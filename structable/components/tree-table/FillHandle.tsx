import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { dragSelectKeyFromTarget } from './dom';

type Props = {
  /** The table's scrolling box; the handle lives in it, so it scrolls with the cells. */
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** Key (`data-key`) of the selection's bottom-right cell; null: no handle. */
  cornerKey: string | null;
  /** Changes whenever cells may have moved (rows, column widths): measured again. */
  layoutKey: unknown;
  onDragStart: () => void;
  /** The pointer is over this body cell while dragging. */
  onDragOver: (cellKey: string) => void;
  /** Released (fill) or cancelled (Escape, lost pointer: back to the block as it was). */
  onDragEnd: (cancelled: boolean) => void;
};

/** Distance from the scroller's edge (px) at which dragging scrolls on. */
const AUTO_SCROLL_EDGE = 32;

/**
 * Google Sheets' fill handle: a small square on the selection's bottom-right corner. Dragging it down or right
 * (mouse, pen or touch) copies the selected cells there.
 */
export default function FillHandle({ scrollerRef, cornerKey, layoutKey, onDragStart, onDragOver, onDragEnd }: Props) {
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !cornerKey) {
      setPlace(null);
      return undefined;
    }
    const measure = () => {
      const cell = scroller.querySelector<HTMLElement>(`[data-key="${CSS.escape(cornerKey)}"]`);
      if (!cell) {
        if (!draggingRef.current) setPlace(null);
        return;
      }
      const cellBox = cell.getBoundingClientRect();
      const box = scroller.getBoundingClientRect();
      setPlace({ top: cellBox.bottom - box.top + scroller.scrollTop, left: cellBox.right - box.left + scroller.scrollLeft });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.querySelector('table') ?? scroller);
    // Frozen (sticky) columns move against the content when scrolled sideways.
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', measure);
    };
  }, [scrollerRef, cornerKey, layoutKey]);

  const finish = (cancelled: boolean) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    onDragEnd(cancelled);
  };

  useEffect(() => {
    if (!dragging) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish(true);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dragging]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // No drag-select of the table, no text selection.
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    setDragging(true);
    onDragStart();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const scroller = scrollerRef.current;
    if (scroller) {
      const box = scroller.getBoundingClientRect();
      if (event.clientY > box.bottom - AUTO_SCROLL_EDGE) scroller.scrollBy(0, AUTO_SCROLL_EDGE / 2);
      if (event.clientX > box.right - AUTO_SCROLL_EDGE) scroller.scrollBy(AUTO_SCROLL_EDGE / 2, 0);
    }
    const under = document.elementFromPoint(event.clientX, event.clientY);
    const key = under ? dragSelectKeyFromTarget(under) : null;
    if (key) onDragOver(key);
  };

  if (!place) return null;
  return (
    <div
      className={`fill-handle${dragging ? ' fill-handle-dragging' : ''}`}
      style={{ top: place.top, left: place.left }}
      title="Drag down or right to fill"
      aria-hidden
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => finish(false)}
      onPointerCancel={() => finish(true)}
      onClick={(event) => event.stopPropagation()}
    />
  );
}
