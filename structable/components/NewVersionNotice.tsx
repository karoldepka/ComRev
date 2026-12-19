'use client';

import { useEffect } from 'react';
import { toast } from 'sonner';
import { newerVersion$, watchForNewVersion } from '../services/appVersion';
import { DEFAULT_SETTINGS, settings$ } from '../services/settings';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import logger from '../utils/logger';

const NOTICE_ID = 'new-version';
/** How long a tab is out of view before it reloads by itself (a change drawn or typed just before is saved by then). */
const HIDDEN_BEFORE_RELOAD_MS = 60_000;

/** Whether something is being typed or edited on the page now (a reload would interrupt it). */
const isEditing = (): boolean => Boolean(document.activeElement?.closest('input, textarea, select, [contenteditable="true"]'));

/**
 * Tells when a newer version of the app is out (a Reload button), and, as set, reloads a tab out of view by itself:
 * an old page left open would go on sending what its old code does. What was changed is on this device first, so a
 * reload loses nothing.
 */
export default function NewVersionNotice() {
  const isNewer = useBehaviorSubject(newerVersion$, false);
  const { reloadForNewVersion } = useBehaviorSubject(settings$, DEFAULT_SETTINGS);

  useEffect(() => watchForNewVersion(), []);

  useEffect(() => {
    if (!isNewer) return;
    toast.info('A newer version of the app is out', {
      id: NOTICE_ID,
      duration: Infinity,
      action: { label: 'Reload', onClick: () => window.location.reload() },
    });
  }, [isNewer]);

  useEffect(() => {
    if (!isNewer || !reloadForNewVersion) return;
    let timer: number | null = null;
    const reloadIfStillAway = () => {
      if (document.visibilityState !== 'hidden' || isEditing()) return;
      logger.info({}, 'app version: reloading a tab out of view to the newer version');
      window.location.reload();
    };
    const onVisibility = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = document.visibilityState === 'hidden' ? window.setTimeout(reloadIfStillAway, HIDDEN_BEFORE_RELOAD_MS) : null;
    };
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [isNewer, reloadForNewVersion]);

  return null;
}
