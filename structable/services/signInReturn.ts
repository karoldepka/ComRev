/**
 * Coming back from signing in. Google or the link in the email brings the browser back to the address it left, with
 * the sign-in (or why it failed) after the `#`: where the app's addresses have the cell (`#row--column`). So the
 * browser is sent back to the address without it, and the cell is kept on this device and put back afterwards.
 */
import { localStore } from './localStore';

/** An address in the app: the page (with its filters), and what follows the `#`. */
export type KeptPlace = { page: string; hash: string };

const pageOf = ({ pathname, search }: Pick<URL, 'pathname' | 'search'>): string => `${pathname}${search}`;

/** Where to come back to after signing in; the cell shown now is kept until then. */
export function returnAddress(): string {
  const { origin, hash } = window.location;
  const page = pageOf(window.location);
  localStore.setSignInPlace(hash ? { page, hash } : null);
  return `${origin}${page}`;
}

/** Why signing in failed, as an address someone was brought back to tells it; null: it does not. */
export function signInFailureIn(hash: string): string | null {
  const told = new URLSearchParams(hash.replace(/^#/, ''));
  if (!told.has('error')) return null;
  return told.get('error_description') || told.get('error');
}

/** The address of `page` with the cell kept for it (none when it was kept for another page). */
export const addressWith = (page: string, kept: KeptPlace | null): string => `${page}${kept?.page === page ? kept.hash : ''}`;

const replaceAddress = (address: string): void => window.history.replaceState(window.history.state, '', address);

/** Puts the cell back into the address after a sign-in, when one was kept. */
export function returnToPlace(): void {
  const kept = localStore.getSignInPlace();
  if (!kept) return;
  localStore.setSignInPlace(null);
  replaceAddress(addressWith(pageOf(window.location), kept));
}

/**
 * Why the sign-in failed that brought the browser here; null: none did. It is taken out of the address, so the sign-in
 * library does not read it too (it would sign out whoever is signed in).
 */
export function takeSignInFailure(): string | null {
  if (typeof window === 'undefined') return null;
  const failure = signInFailureIn(window.location.hash);
  if (failure !== null) replaceAddress(pageOf(window.location));
  return failure;
}

/** Once the page has started (which puts the address it was opened with back): the cell again in place of the failure. */
export function returnAfterFailure(): void {
  if (signInFailureIn(window.location.hash) !== null) replaceAddress(pageOf(window.location));
  returnToPlace();
}
