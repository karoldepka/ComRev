'use client';

import { CloudOff } from 'lucide-react';
import { toast } from 'sonner';
import logger from '../utils/logger';
import { problemOf } from '../utils/problems';
import { storeProblemOf } from '../utils/storeProblems';

const CONNECTION_TOAST_ID = 'no-connection';
const CONNECTION_TOAST_MS = 5_000;
/** Something wrong stays long enough to be read and copied. */
const UNEXPECTED_TOAST_MS = 15_000;

/** The calm look of what is expected now and then: no red, no alarm. */
function showConnectionToast(title: string, description: string, id?: string): void {
  toast(title, { id, description, icon: <CloudOff size={18} aria-hidden />, className: 'toast-connection', duration: CONNECTION_TOAST_MS });
}

/** The look of what should not happen: red, longer on screen, with the reason and a way to copy it whole. */
function showUnexpectedToast(title: string, description: string, details: string, id?: string): void {
  toast.error(title, {
    id,
    description,
    duration: UNEXPECTED_TOAST_MS,
    action: {
      label: 'Copy details',
      onClick: () => {
        navigator.clipboard.writeText(`${title}\n${details}`)
          .catch((error: unknown) => logger.warn({ error: String(error) }, 'could not copy the details of a problem'));
      },
    },
  });
}

/**
 * Says that something the user did could not be done: `what` ("Could not rename the table"), and why. A network
 * failure is told calmly; refused data and faults stand out.
 */
export function showProblem(what: string, error: unknown, options: { id?: string } = {}): void {
  const { kind, reason } = problemOf(error);
  if (kind === 'connection') {
    logger.warn({ what, error: String(error) }, 'could not reach the server');
    showConnectionToast(what, `${reason} Try again in a moment.`, options.id);
    return;
  }
  logger.error({ what, kind, error: String(error) }, 'problem shown to the user');
  showUnexpectedToast(what, reason, String(error), options.id);
}

/**
 * Says that a read which is tried again by itself failed. Everything waiting for the same connection shares one
 * toast, so a lost connection is told once, not once per list.
 */
export function showLoadProblem(what: string, error: unknown, id: string): void {
  if (problemOf(error).kind !== 'connection') {
    showProblem(what, error, { id });
    return;
  }
  logger.warn({ what, error: String(error) }, 'could not reach the server; trying again');
  showConnectionToast('Can’t reach the server', `${problemOf(error).reason} Trying again…`, CONNECTION_TOAST_ID);
}

/** The connection is back: the toast about it goes at once. */
export const clearLoadProblem = () => { toast.dismiss(CONNECTION_TOAST_ID); };

/** A change the server refused: never sent again by itself, so the user is told what it was, why, and where it is kept. */
export function showRefusedChange(change: string, reason: string): void {
  showUnexpectedToast(`The server refused a change: ${change}`, `${problemOf(reason).reason} It is kept: click the sync status (top right) to send it again or discard it.`, reason);
}

const STORAGE_TOAST_ID = 'device-storage';

/** This device can't store changes: closing the tab would lose them. Told until it can again, or the server has them. */
export function showStorageFault(fault: string): void {
  toast.warning('This device can’t save your changes', {
    id: STORAGE_TOAST_ID,
    description: `${fault[0].toUpperCase()}${fault.slice(1)}. They are in this tab only: keep it open until the sync status (top right) says they are synced.`,
    duration: Infinity,
    closeButton: true,
  });
}

export const clearStorageFault = () => { toast.dismiss(STORAGE_TOAST_ID); };

/** The same trouble with a database is told again only after this long: it is found anew by every read. */
const STORE_PROBLEM_AGAIN_MS = 10 * 60_000;
const storeProblemsToldAt = new Map<string, number>();

/** Trouble the server reports about one of its databases. `method`: what it was doing. */
export function showStoreProblem(method: string, message: string): void {
  const { kind, title, reason } = storeProblemOf(message);
  const id = kind === 'other' ? `store-error-${method}` : `store-${kind}`;
  if (Date.now() - (storeProblemsToldAt.get(id) ?? 0) < STORE_PROBLEM_AGAIN_MS) return;
  storeProblemsToldAt.set(id, Date.now());
  if (kind === 'slow') showConnectionToast(title, reason, id);
  else showUnexpectedToast(title, reason, `${method}: ${message}`, id);
}
