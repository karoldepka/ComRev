import { backendFetch, HAS_BACKEND, REST_BASE } from './apiBase';
import logger from '../utils/logger';

/** What a web page is, as its tags say (fetched by the server: the browser may not read other sites). */
export type UrlPreview = {
  url: string;
  title?: string | null;
  description?: string | null;
  image?: string | null;
  site_name?: string | null;
};

const STORAGE_KEY = 'structable:url-previews';
/** Previews kept on the device (the oldest go first). */
const MAX_KEPT = 300;

let kept: Map<string, UrlPreview> | null = null;
const inFlight = new Map<string, Promise<UrlPreview | null>>();
/** Pages that could not be previewed this session (not asked again until reload). */
const failed = new Set<string>();

function keptPreviews(): Map<string, UrlPreview> {
  if (kept) return kept;
  kept = new Map();
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as [string, UrlPreview][];
    kept = new Map(stored);
  } catch (error) {
    logger.warn({ error }, 'urlPreview: could not read kept previews');
  }
  return kept;
}

function keep(url: string, preview: UrlPreview): void {
  const previews = keptPreviews();
  previews.delete(url);
  previews.set(url, preview);
  while (previews.size > MAX_KEPT) previews.delete(previews.keys().next().value as string);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...previews]));
  } catch (error) {
    logger.warn({ error }, 'urlPreview: could not keep previews');
  }
}

/** A preview with something to show (a page read without its tags is asked again next session). */
const hasContent = (preview: UrlPreview | undefined): preview is UrlPreview => Boolean(preview?.title || preview?.image);

/** The preview already on this device, if any. */
export const knownUrlPreview = (url: string): UrlPreview | undefined => {
  const known = keptPreviews().get(url);
  return hasContent(known) ? known : undefined;
};

/** The page's preview: from this device, else asked of the server once (null when it has none or is unreachable). */
export function urlPreview(url: string): Promise<UrlPreview | null> {
  const known = knownUrlPreview(url);
  if (known) return Promise.resolve(known);
  if (!HAS_BACKEND || failed.has(url)) return Promise.resolve(null);
  const pending = inFlight.get(url);
  if (pending) return pending;
  const started = performance.now();
  const request = backendFetch(`${REST_BASE}/url-preview?url=${encodeURIComponent(url)}`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      const preview = (await response.json()) as UrlPreview;
      logger.info(`urlPreview: ${url} in ${Math.round(performance.now() - started)} ms`);
      if (!hasContent(preview)) {
        failed.add(url);
        return null;
      }
      keep(url, preview);
      return preview;
    })
    .catch((error: unknown) => {
      if (navigator.onLine) failed.add(url);
      logger.warn({ error }, `urlPreview: no preview of ${url}`);
      return null;
    })
    .finally(() => inFlight.delete(url));
  inFlight.set(url, request);
  return request;
}
