'use client';

import { usePublishVisibleViewport } from '../hooks/useVisibleViewport';

/** Keeps `--viewport-top`, `--viewport-height` and `--keyboard-inset` up to date for the whole app. */
export default function VisibleViewportVars() {
  usePublishVisibleViewport();
  return null;
}
