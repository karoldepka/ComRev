'use client';

import { useEffect } from 'react';
import logger from '../utils/logger';

/**
 * Registers the app-shell service worker (public/sw.js) so the app opens offline. Production only:
 * in development it would serve stale pages over hot reload.
 */
export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      logger.warn({ error: String(error) }, 'service worker registration failed; the app will not open offline');
    });
  }, []);
  return null;
}
