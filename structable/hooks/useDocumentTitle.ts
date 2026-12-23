'use client';

import { useEffect } from 'react';

const APP_NAME = 'Structable';

/**
 * The browser tab says where you are: "Node · Table — Structable", "Table - Slideshow — Structable" (parts left to
 * right, blanks skipped). Kept so:
 * Next.js puts the layout's title back on navigation (e.g. a filter changing the address), and this restores it.
 */
export function useDocumentTitle(...parts: (string | null | undefined)[]): void {
  const title = [parts.filter((part) => part?.trim()).join(' · '), APP_NAME].filter(Boolean).join(' — ');
  useEffect(() => {
    const keep = () => { if (document.title !== title) document.title = title; };
    keep();
    const observer = new MutationObserver(keep);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [title]);
}
