/*
 * App-shell service worker: the app opens with no network (pages, scripts, styles, the sync WASM).
 * Data is not handled here: backend calls go to another origin and have their own offline copies
 * (services/offlineReads.ts) plus this device's queued changes (services/queuedOverlay.ts).
 *
 * - Pages and Next data requests: network first (a slow or flaky network falls back after
 *   NETWORK_TIMEOUT_MS), else the copy from the last visit. A table zoomed into a node (/t/<table>/<node>)
 *   is the same page as the table: without a copy of its own, the table's is used (zooming loads no page).
 *   A page's query (filters, `?code=` after signing in) only tells the app what to show: pages are kept
 *   by their path, so a filtered address opens offline (or on a slow network) like the plain one.
 * - /_next/static (content-hashed, immutable): cache first.
 * - /wasm (asked for by its content's version, ?v=): cache first; only the newest version is kept, and answers for
 *   any other when offline.
 * - Other files: network first, cached copy when offline.
 */
const CACHE = 'structable-shell-v1';
const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('structable-shell-') && name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

/** What a request is kept under: a page by its path alone (see the top); anything else as asked. */
function cacheKey(request) {
  if (request.mode !== 'navigate') return request;
  const url = new URL(request.url);
  return `${url.origin}${url.pathname}`;
}

async function put(request, response) {
  if (!response || !response.ok || response.type === 'opaque') return;
  const cache = await caches.open(CACHE);
  await cache.put(cacheKey(request), response);
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

async function networkFirst(request) {
  const network = fetch(request);
  // Whatever arrives (even after the timeout) refreshes the cache for next time.
  network.then((response) => put(request, response.clone())).catch(() => {});
  try {
    return await withTimeout(network, NETWORK_TIMEOUT_MS);
  } catch (error) {
    const cached = await caches.match(cacheKey(request)) ?? await cachedTablePage(request);
    if (cached) return cached;
    return network; // nothing cached: let the network (or its error) decide
  }
}

/** The page of the table a node's page belongs to, from its last visit (see services/nodeAddress.ts). */
async function cachedTablePage(request) {
  if (request.mode !== 'navigate') return undefined;
  const page = new URL(request.url).pathname.match(/^\/(t\/[^/]+(\/columns(?=\/))?|tables)/);
  if (!page) return undefined;
  const cache = await caches.open(CACHE);
  // Not a data request for the same address (kept next to the page, told apart by its search and headers).
  return cache.match(page[0], { ignoreVary: true });
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  await put(request, response.clone());
  return response;
}

/** A file whose address names its version: the copy of that version, else the network's (the older ones go), else any. */
async function versionFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    await put(request, response.clone());
    if (response.ok) await dropOtherVersions(request);
    return response;
  } catch (error) {
    const other = await caches.match(request, { ignoreSearch: true });
    if (other) return other;
    throw error;
  }
}

async function dropOtherVersions(request) {
  const cache = await caches.open(CACHE);
  const versions = await cache.keys(request, { ignoreSearch: true });
  await Promise.all(versions.filter((version) => version.url !== request.url).map((version) => cache.delete(version)));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request));
  } else if (url.pathname.startsWith('/wasm/') && url.searchParams.has('v')) {
    event.respondWith(versionFirst(request));
  } else if (url.pathname.startsWith('/_next/webpack-hmr') || url.pathname === '/sw.js') {
    // never cached
  } else {
    event.respondWith(networkFirst(request));
  }
});
