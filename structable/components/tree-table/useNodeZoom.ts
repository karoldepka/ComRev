'use client';

import { useCallback, useEffect, useState } from 'react';

/** URL query param of the node the view is zoomed into (absent = the virtual root, i.e. the whole table). */
export const ZOOM_PARAM = 'node';

const zoomFromUrl = (): string | null => new URLSearchParams(window.location.search).get(ZOOM_PARAM) || null;

const ZOOM_REQUEST_EVENT = 'structable:zoom-request';

/** Asks the table on this page to zoom into `rowId` (from outside it, e.g. a node pinned to the top bar). */
export function requestZoom(rowId: string): void {
  window.dispatchEvent(new CustomEvent<string>(ZOOM_REQUEST_EVENT, { detail: rowId }));
}

/**
 * Which node the tree is zoomed into (null = virtual root). Lives in the URL so a zoomed view is shareable
 * and the browser's Back / Forward step out of / into nodes.
 */
export function useNodeZoom(tableId: string) {
  const [zoomRowId, setZoomRowId] = useState<string | null>(zoomFromUrl);

  useEffect(() => {
    setZoomRowId(zoomFromUrl());
    const onPopState = () => setZoomRowId(zoomFromUrl());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [tableId]);

  /** `replace` swaps the history entry (e.g. leaving a zoom into a node that no longer exists). */
  const zoomTo = useCallback((rowId: string | null, { replace = false }: { replace?: boolean } = {}) => {
    const url = new URL(window.location.href);
    if (rowId) url.searchParams.set(ZOOM_PARAM, rowId);
    else url.searchParams.delete(ZOOM_PARAM);
    url.hash = '';
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
    setZoomRowId(rowId);
  }, []);

  useEffect(() => {
    const onRequest = (event: Event) => zoomTo((event as CustomEvent<string>).detail);
    window.addEventListener(ZOOM_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(ZOOM_REQUEST_EVENT, onRequest);
  }, [zoomTo]);

  return { zoomRowId, zoomTo };
}
