'use client';

import { useEffect, useRef } from 'react';
import { searchWithSlide, slideOfSearch } from '../../services/nodeAddress';

/** Marks the history entry the slideshow added (Back then closes it; closing it steps back over it). */
const OPENED_HERE = 'structableSlideshow';

const addressWithSlide = (rowId: string | null): string => {
  const { pathname, search, hash } = window.location;
  return `${pathname}${searchWithSlide(search, rowId)}${hash}`;
};
const openedHere = (): boolean => Boolean((window.history.state as Record<string, unknown> | null)?.[OPENED_HERE]);

type Options = {
  tableId: string;
  /** The table's nodes are there to show (the address's slide is opened once they are). */
  ready: boolean;
  isOpen: boolean;
  open: (rowId: string) => void;
  close: () => void;
};

/**
 * The slideshow in the page's address (`?slide=<node>`), kept as it moves: a reload, a bookmark or a link opens it
 * where it was. Opening it adds a history entry, so Back (a phone's back gesture too) closes it.
 */
export function useSlideshowAddress({ tableId, ready, isOpen, open, close }: Options) {
  const latest = useRef({ isOpen, open, close });
  latest.current = { isOpen, open, close };
  const checkedTableRef = useRef<string | null>(null);

  useEffect(() => {
    if (!ready || checkedTableRef.current === tableId) return;
    checkedTableRef.current = tableId;
    const rowId = slideOfSearch(window.location.search);
    if (rowId && !latest.current.isOpen) latest.current.open(rowId);
  }, [ready, tableId]);

  useEffect(() => {
    const onPopState = () => {
      const rowId = slideOfSearch(window.location.search);
      if (!rowId && latest.current.isOpen) latest.current.close();
      else if (rowId && !latest.current.isOpen) latest.current.open(rowId);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  return {
    /** Opened by the user, at `rowId`: a new history entry. */
    opened: (rowId: string | null) => {
      window.history.pushState({ ...(window.history.state ?? {}), [OPENED_HERE]: true }, '', addressWithSlide(rowId));
    },
    /** Now showing `rowId`. */
    shown: (rowId: string) => {
      const address = addressWithSlide(rowId);
      if (address !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        window.history.replaceState(window.history.state, '', address);
      }
    },
    /** Closed by the user: back over the entry it added, else the address without it. */
    closed: () => {
      if (openedHere()) window.history.back();
      else window.history.replaceState(window.history.state, '', addressWithSlide(null));
    },
  };
}
