import { createClient, type Session } from '@supabase/supabase-js';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { filter } from 'rxjs/operators';
import logger from '../utils/logger';
import { returnAddress, returnToPlace, takeSignInFailure } from './signInReturn';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabaseConfig';

/** Where the sign-in library keeps the session in this browser (its own default name; given, as it is read here too). */
const SESSION_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`;

/** Why the sign-in that brought the browser to this page failed; null: none did. (Before the library reads the address.) */
export const signInFailure: string | null = takeSignInFailure();

/**
 * Sign-in (Supabase Auth). The session is kept in this browser's storage, so a signed-in user can use the
 * app offline; the access token is refreshed automatically when online. Sign-in links use the implicit
 * flow, so a link opened in another browser (e.g. a phone's mail app) still signs in there.
 */
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: SESSION_KEY },
});

// ── Who is signed in ──────────────────────────────────────────────────────────

/**
 * Who is signed in, from this browser's storage at once: also offline, and when the access token has expired (the
 * library answers only once it has a new one, or gave up after half a minute). null: signed out. undefined: not known
 * yet (nothing is stored; the page may have been opened by a sign-in link).
 */
export const session$ = new BehaviorSubject<Session | null | undefined>(storedSession() ?? undefined);

if (typeof window !== 'undefined') {
  supabase.auth.onAuthStateChange((event, next) => {
    // No session without a sign-out: the token could not be renewed for now, whoever is signed in stays so.
    const session = event === 'SIGNED_OUT' ? null : next ?? storedSession();
    // Before the app is drawn for whoever this is: it goes to the cell in the address.
    if (event === 'SIGNED_IN') returnToPlace();
    if (JSON.stringify(session) !== JSON.stringify(session$.value)) session$.next(session);
  });
}

/** The session as stored; its access token may have expired. */
function storedSession(): Session | null {
  if (typeof window === 'undefined') return null;
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Partial<Session> | null;
    return session?.access_token && session.user?.id ? session as Session : null;
  } catch (error) {
    logger.warn({ error: String(error) }, 'auth: could not read the stored session');
    return null;
  }
}

/** Who is signed in, once that is known. */
export function knownSession(): Promise<Session | null> {
  return firstValueFrom(session$.pipe(filter((session) => session !== undefined)));
}

const onSessionChange = (changed: () => void) => {
  const subscription = session$.subscribe(changed);
  return () => subscription.unsubscribe();
};

/** The current session; `undefined` until it is known (see session$). */
export function useSession(): Session | null | undefined {
  return useSyncExternalStore(onSessionChange, () => session$.value, () => undefined);
}

// ── The access token requests carry ───────────────────────────────────────────

/** A token about to expire is renewed before it is used. */
const TOKEN_MARGIN_MS = 10_000;
/** How long a request waits for a new token: longer, and it is better answered from this device's copies. */
const RENEWAL_WAIT_MS = 5_000;
/** The server refusing tokens again and again (e.g. this device's clock is wrong) must not renew them all the time. */
const RENEWALS_APART_MS = 30_000;

const isExpired = (session: Session) => (session.expires_at ?? Infinity) * 1000 - Date.now() < TOKEN_MARGIN_MS;

/**
 * The signed-in user's access token, renewed first when it has expired; null when signed out. Throws when it can't be
 * renewed now: a signed-in user's request never goes out as nobody's (the answer would lack all that is private).
 */
export async function accessToken(): Promise<string | null> {
  const session = await knownSession();
  if (!session) return null;
  if (!isExpired(session)) return session.access_token;
  if (!navigator.onLine) throw new Error('Offline, and the sign-in has expired');
  const renewed = firstValueFrom(session$.pipe(filter((next) => next !== undefined && (next === null || !isExpired(next)))));
  void renewToken();
  const next = await Promise.race([renewed, new Promise<undefined>((resolve) => { setTimeout(resolve, RENEWAL_WAIT_MS); })]);
  if (next === undefined) throw new Error('The sign-in has expired and could not be renewed yet');
  return next?.access_token ?? null;
}

/** Asks for a new token (told by session$) when this one has expired. */
async function renewToken(): Promise<void> {
  const { error } = await supabase.auth.getSession();
  if (error) logger.warn({ error: error.message }, 'auth: could not renew the sign-in for now');
}

let lastRenewal = 0;

/** The server did not take the access token (it expired while this tab slept, or this device's clock is wrong): asks for a new one. */
export async function renewRefusedToken(): Promise<void> {
  if (!session$.value || Date.now() - lastRenewal < RENEWALS_APART_MS) return;
  lastRenewal = Date.now();
  logger.info('auth: the server refused the access token; asking for a new one');
  const { error } = await supabase.auth.refreshSession();
  if (error) logger.warn({ error: error.message }, 'auth: could not renew the sign-in for now');
}

// ── Signing in and out ────────────────────────────────────────────────────────

/** Sends a sign-in link; it brings the user back to the page they are on. */
export async function sendSignInLink(email: string): Promise<void> {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: returnAddress(), shouldCreateUser: true },
  });
  if (error) throw error;
}

export async function signInWithGoogle(): Promise<void> {
  const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: returnAddress() } });
  if (error) throw error;
}

// ── Skipping sign-in (for now) ─────────────────────────────────────────────────
// Remembered per device. Signed out, the app shows what is open to everyone.

const SKIP_KEY = 'structable.skipSignIn';
const SKIP_CHANGED = 'structable:skip-sign-in-changed';

export function isSignInSkipped(): boolean {
  try { return localStorage.getItem(SKIP_KEY) === '1'; } catch { return false; }
}

function setSignInSkipped(skipped: boolean): void {
  try {
    if (skipped) localStorage.setItem(SKIP_KEY, '1');
    else localStorage.removeItem(SKIP_KEY);
  } catch (error) {
    logger.warn({ error: String(error) }, 'auth: could not remember the sign-in choice on this device');
  }
  window.dispatchEvent(new Event(SKIP_CHANGED));
}

/** Whether this device chose to continue without signing in (follows changes from other components). */
export function useSignInSkipped(): boolean {
  // Read at once (no flash of the sign-in screen); on the server there is no choice yet.
  const [skipped, setSkipped] = useState(() => typeof window !== 'undefined' && isSignInSkipped());
  useEffect(() => {
    const read = () => setSkipped(isSignInSkipped());
    read();
    window.addEventListener(SKIP_CHANGED, read);
    return () => window.removeEventListener(SKIP_CHANGED, read);
  }, []);
  return skipped;
}

// ── Asking to sign in ─────────────────────────────────────────────────────────

/** "Sign in" was chosen while the app was open: the sign-in screen shows, until someone is signed in or it is left. */
export const signInAsked$ = new BehaviorSubject(false);
session$.subscribe((session) => { if (session && signInAsked$.value) signInAsked$.next(false); });

export const askToSignIn = (): void => signInAsked$.next(true);

/** Back to the app, signed out: from now on this device opens it without asking. */
export function continueSignedOut(): void {
  setSignInSkipped(true);
  signInAsked$.next(false);
}

export async function signOut(): Promise<void> {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

/** Sign-in methods enabled for the project (e.g. whether to show the Google button). */
export async function enabledProviders(): Promise<string[]> {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY } });
  if (!response.ok) throw new Error(`auth settings: HTTP ${response.status}`);
  const settings = await response.json() as { external?: Record<string, boolean> };
  return Object.entries(settings.external ?? {}).filter(([, enabled]) => enabled).map(([provider]) => provider);
}
