/** Base URL of the backend's REST API (files, admin endpoints, column patches). */
export const REST_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

/**
 * False for a production build without NEXT_PUBLIC_API_URL (e.g. a Vercel deploy
 * of this frontend alone): reads then come from offline copies (see offlineReads.ts)
 * instead of probing the visitor's localhost, which would trigger the browser's
 * local-network-access prompt.
 */
export const HAS_BACKEND = Boolean(process.env.NEXT_PUBLIC_API_URL) || process.env.NODE_ENV === 'development';
