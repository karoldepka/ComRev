'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { NODE_PARAM, nodeAddress, nodeOfAddress } from '../../services/nodeAddress';
import { keepFilterParams } from '../../services/filterAddress';

/** The node in the page's address (none: the virtual root, i.e. the whole table). */
const zoomFromUrl = (): string | null => nodeOfAddress(window.location.pathname, window.location.search);

/** An address written the older way (`?node=<id>`) becomes today's, in place. */
function tidyAddress(): void {
  const { pathname, search, hash } = window.location;
  // Any other query is not ours to remove (signing in comes back with `?code=…`).
  if (!new URLSearchParams(search).has(NODE_PARAM)) return;
  const address = keepFilterParams(nodeAddress(pathname, zoomFromUrl()), search);
  if (address !== `${pathname}${search}`) window.history.replaceState(null, '', `${address}${hash}`);
}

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
  // Also followed when a link changes it (the table stays on the page).
  const path = usePathname();

  useEffect(() => {
    setZoomRowId(zoomFromUrl());
    tidyAddress();
    const onPopState = () => setZoomRowId(zoomFromUrl());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [tableId, path]);

  /** `replace` swaps the history entry (e.g. leaving a zoom into a node that no longer exists). */
  const zoomTo = useCallback((rowId: string | null, { replace = false }: { replace?: boolean } = {}) => {
    // A zoom keeps the view's filters (they stay applied, so the address keeps naming them).
    const url = keepFilterParams(nodeAddress(window.location.pathname, rowId), window.location.search);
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
