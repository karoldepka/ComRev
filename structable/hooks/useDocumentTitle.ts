'use client';

import { useEffect } from 'react';

const APP_NAME = 'Structable';

/** The browser tab says where you are: "Node · Table — Structable" (parts left to right, blanks skipped). */
export function useDocumentTitle(...parts: (string | null | undefined)[]): void {
  const title = [parts.filter((part) => part?.trim()).join(' · '), APP_NAME].filter(Boolean).join(' — ');
  useEffect(() => {
    document.title = title;
  }, [title]);
}
