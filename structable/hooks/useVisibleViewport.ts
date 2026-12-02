'use client';

import { useEffect, useSyncExternalStore } from 'react';

/**
 * The part of the page the user can actually see: below any browser chrome and above the on-screen keyboard
 * (iOS Safari overlays the keyboard instead of resizing the page; Android resizes it). In CSS pixels of the
 * layout viewport, i.e. what `position: fixed` uses.
 */
export type VisibleViewport = {
  top: number;
  height: number;
  width: number;
  /** Height of whatever covers the bottom of the layout viewport (the on-screen keyboard). */
  keyboardInset: number;
};

const FALLBACK: VisibleViewport = { top: 0, height: 800, width: 1200, keyboardInset: 0 };
let current: VisibleViewport = FALLBACK;

function read(): VisibleViewport {
  const viewport = window.visualViewport;
  const height = viewport?.height ?? window.innerHeight;
  const top = viewport?.offsetTop ?? 0;
  const next: VisibleViewport = {
    top: Math.round(top),
    height: Math.round(height),
    width: Math.round(viewport?.width ?? window.innerWidth),
    keyboardInset: Math.max(0, Math.round(window.innerHeight - height - top)),
  };
  const same = next.top === current.top && next.height === current.height
    && next.width === current.width && next.keyboardInset === current.keyboardInset;
  if (!same) current = next;
  return current;
}

function subscribe(listener: () => void): () => void {
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', listener);
  viewport?.addEventListener('scroll', listener);
  window.addEventListener('resize', listener);
  return () => {
    viewport?.removeEventListener('resize', listener);
    viewport?.removeEventListener('scroll', listener);
    window.removeEventListener('resize', listener);
  };
}

/** The visible viewport, re-rendering when the keyboard opens/closes, the window resizes or the page zooms. */
export function useVisibleViewport(): VisibleViewport {
  return useSyncExternalStore(subscribe, read, () => FALLBACK);
}

/**
 * Publishes the visible viewport as CSS vars on <html> — `--viewport-top`, `--viewport-height`,
 * `--keyboard-inset` — so fixed bars, dialogs and sheets stay in the part the user can see. Mounted once.
 */
export function usePublishVisibleViewport(): void {
  useEffect(() => {
    const root = document.documentElement;
    const publish = () => {
      const { top, height, keyboardInset } = read();
      root.style.setProperty('--viewport-top', `${top}px`);
      root.style.setProperty('--viewport-height', `${height}px`);
      root.style.setProperty('--keyboard-inset', `${keyboardInset}px`);
    };
    publish();
    const unsubscribe = subscribe(publish);
    return () => {
      unsubscribe();
      for (const name of ['--viewport-top', '--viewport-height', '--keyboard-inset']) root.style.removeProperty(name);
    };
  }, []);
}
