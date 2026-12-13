import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useVisibleViewport } from './useVisibleViewport';

/** Gap kept between a menu and every window edge. */
const VIEWPORT_PADDING_PX = 8;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/**
 * Bottom of the usable window area: the visible viewport (excludes a phone's on-screen keyboard and browser bars),
 * minus `--menu-bottom-inset` (bars fixed to the bottom of the page, e.g. the outliner toolbar).
 */
function usableViewportBottom(): number {
  const visibleBottom = window.visualViewport
    ? window.visualViewport.offsetTop + window.visualViewport.height
    : window.innerHeight;
  const inset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--menu-bottom-inset')) || 0;
  return Math.min(visibleBottom, window.innerHeight) - inset;
}

export type MenuAnchor = {
  /** Page coordinates of the menu's top-left corner. */
  top: number;
  left: number;
  /** Page y for the menu's bottom edge when it opens upward instead, e.g. just above the button that opened it. */
  flipBottom?: number;
};

/**
 * Page position for a menu portaled to <body>, nudged so the whole menu stays inside the window
 * (left edge wins when the menu is wider than the window). A menu that doesn't fit below its
 * anchor opens upward from `flipBottom` when given and that fits; otherwise it is clamped.
 * align 'end' puts the menu's right edge at anchor.left. Hidden until measured, so it never
 * flashes at an off-screen spot. Placed again when the visible viewport changes (keyboard, resize) and when the
 * menu's own size changes (e.g. its list of actions gives way to a note's editor: it stays by its anchor).
 */
export function useClampedMenuPosition(anchor: MenuAnchor, align: 'start' | 'end' = 'start') {
  const ref = useRef<HTMLDivElement>(null);
  const viewport = useVisibleViewport();
  const [style, setStyle] = useState<CSSProperties>({
    position: 'absolute',
    top: anchor.top,
    left: anchor.left,
    visibility: 'hidden',
  });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let placedSize = '';
    const place = () => {
    // Measure at the page origin: near the right edge the browser would shrink the menu to fit,
    // and it would widen again (past the edge) once moved left.
    element.style.left = '0px';
    element.style.top = '0px';
    // A menu taller than the usable area scrolls inside it instead of running off the bottom.
    const bottomLimit = usableViewportBottom() - VIEWPORT_PADDING_PX;
    const maxHeight = Math.max(bottomLimit - VIEWPORT_PADDING_PX, 120);
    element.style.maxHeight = `${maxHeight}px`;
    element.style.overflowY = 'auto';
    const { width, height } = element.getBoundingClientRect();
    placedSize = `${Math.round(width)}x${Math.round(height)}`;
    const viewportLeft = (align === 'end' ? anchor.left - width : anchor.left) - window.scrollX;
    let viewportTop = anchor.top - window.scrollY;
    const fitsBelow = viewportTop + height <= bottomLimit;
    if (!fitsBelow && anchor.flipBottom !== undefined) {
      const flippedTop = anchor.flipBottom - window.scrollY - height;
      if (flippedTop >= VIEWPORT_PADDING_PX) viewportTop = flippedTop;
    }
    const top = clamp(viewportTop, VIEWPORT_PADDING_PX, bottomLimit - height) + window.scrollY;
    const left = clamp(viewportLeft, VIEWPORT_PADDING_PX, window.innerWidth - width - VIEWPORT_PADDING_PX) + window.scrollX;
    // Also written directly: React skips style values equal to its last render, which would keep the measuring spot.
    element.style.top = `${top}px`;
    element.style.left = `${left}px`;
    setStyle({ position: 'absolute', top, left, maxHeight, overflowY: 'auto', visibility: 'visible' });
    };
    place();
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.target.getBoundingClientRect();
      if (`${Math.round(box.width)}x${Math.round(box.height)}` !== placedSize) place();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [anchor.top, anchor.left, anchor.flipBottom, align, viewport]);

  return { ref, style };
}
