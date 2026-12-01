import { createClient, type Session } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';
import logger from '../utils/logger';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabaseConfig';

/**
 * Sign-in (Supabase Auth). The session is kept in this browser's storage, so a signed-in user can use the
 * app offline; the access token is refreshed automatically when online. Sign-in links use the implicit
 * flow, so a link opened in another browser (e.g. a phone's mail app) still signs in there.
 */
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

/** The current session; `undefined` while it is being read from storage. */
export function useSession(): Session | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    supabase.auth.getSession()
      .then(({ data, error }) => {
        if (error) logger.warn({ error: error.message }, 'auth: could not read the session');
        if (active) setSession(data.session);
      });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => { if (active) setSession(next); });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);
  return session;
}

/** Sends a sign-in link; it brings the user back to the page they are on. */
export async function sendSignInLink(email: string): Promise<void> {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.href, shouldCreateUser: true },
  });
  if (error) throw error;
}

export async function signInWithGoogle(): Promise<void> {
  const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.href } });
  if (error) throw error;
}

// ── Skipping sign-in (for now) ─────────────────────────────────────────────────
// Remembered per device; the backend still accepts signed-out requests until sharing exists.

const SKIP_KEY = 'structable.skipSignIn';
const SKIP_CHANGED = 'structable:skip-sign-in-changed';

export function isSignInSkipped(): boolean {
  try { return localStorage.getItem(SKIP_KEY) === '1'; } catch { return false; }
}

export function setSignInSkipped(skipped: boolean): void {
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
