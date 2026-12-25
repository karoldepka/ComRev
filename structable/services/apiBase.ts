/**
 * Where this device keeps another backend to use than the build's (an https address; REST and gRPC-Web there).
 * Only the browser checks set it (e2e/harness.mjs: the tests' own backend and databases); never read from a link,
 * which could send someone's data elsewhere. SyncIndicator shows it.
 */
export const BACKEND_OVERRIDE_KEY = 'structable.backend';

/** The backend this device was pointed at instead of the build's; null: the build's. */
export const BACKEND_OVERRIDE: string | null = backendOverride();

function backendOverride(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const address = (window.localStorage.getItem(BACKEND_OVERRIDE_KEY) ?? '').trim().replace(/\/+$/, '');
    return /^https?:\/\/[^\s/]+$/i.test(address) ? address : null;
  } catch {
    return null; // storage off: the build's backend
  }
}

/** Base URL of the backend's REST API (files, admin endpoints, column patches). */
export const REST_BASE = BACKEND_OVERRIDE ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
/** Base URL of the backend's gRPC-Web sync (the sync client's). */
export const GRPC_BASE = BACKEND_OVERRIDE ?? process.env.NEXT_PUBLIC_GRPC_URL ?? 'http://localhost:3002';

/**
 * False for a production build without NEXT_PUBLIC_API_URL (e.g. a Vercel deploy
 * of this frontend alone): reads then come from offline copies (see offlineReads.ts)
 * instead of probing the visitor's localhost, which would trigger the browser's
 * local-network-access prompt.
 */
export const HAS_BACKEND = Boolean(BACKEND_OVERRIDE) || Boolean(process.env.NEXT_PUBLIC_API_URL) || process.env.NODE_ENV === 'development';

/**
 * fetch() to this app's backend as the signed-in user: adds the session's access token (none when signed
 * out) and the links this device has, so the backend applies that user's access. Every backend call goes through here.
 */
export async function backendFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const [{ accessToken, renewRefusedToken }, { LINKS_HEADER, linksHeader }] = await Promise.all([import('./auth'), import('./links')]);
  const token = await accessToken();
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const links = linksHeader();
  if (links) headers.set(LINKS_HEADER, links);
  const response = await fetch(url, { ...init, headers });
  if (response.status === 401 && token) void renewRefusedToken();
  return response;
}
