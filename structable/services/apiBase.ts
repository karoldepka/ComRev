/** Base URL of the backend's REST API (files, admin endpoints, column patches). */
export const REST_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

/**
 * False for a production build without NEXT_PUBLIC_API_URL (e.g. a Vercel deploy
 * of this frontend alone): reads then come from offline copies (see offlineReads.ts)
 * instead of probing the visitor's localhost, which would trigger the browser's
 * local-network-access prompt.
 */
export const HAS_BACKEND = Boolean(process.env.NEXT_PUBLIC_API_URL) || process.env.NODE_ENV === 'development';

/**
 * fetch() to this app's backend as the signed-in user: adds the session's access token (none when signed
 * out), so the backend applies that user's access. Every backend call goes through here.
 */
export async function backendFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const { supabase } = await import('./auth');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(url, { ...init, headers });
}
