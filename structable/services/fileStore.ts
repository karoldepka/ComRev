import { openDB, type IDBPDatabase } from 'idb';
import { newId } from '../utils/ids';
import { backendFetch, REST_BASE } from './apiBase';
import logger from '../utils/logger';

/** File metadata stored in a cell; the bytes live in the server database under `id`. */
export type FileRef = { id: string; name: string; mime_type: string; size_bytes: number };

/** A file waiting for the server: its bytes, or (an image copied from a web page) its public address. */
type PendingFile = { ref: FileRef; blob?: Blob; sourceUrl?: string };

/** A file not on the server yet, as the sync panel shows it: how often it was tried, and why the last try failed. */
export type PendingUpload = { ref: FileRef; sourceUrl?: string; since: number; attempts: number; problem?: string };

const DB_NAME = 'structable-files';
const STORE = 'pending';
const MAX_RETRY_MS = 30_000;

// Offline-first: a file is kept in IndexedDB until the server confirms it, and plays from there meanwhile.
const objectUrls = new Map<string, string>();
const uploading = new Map<string, PendingUpload>();
const listeners = new Set<(uploads: PendingUpload[]) => void>();
const failureListeners = new Set<(failure: FileFailure) => void>();
let dbPromise: Promise<IDBPDatabase> | null = null;

const db = () => (dbPromise ??= openDB(DB_NAME, 1, { upgrade: (d) => d.createObjectStore(STORE) }));
const notify = () => listeners.forEach((listener) => listener([...uploading.values()]));

export const isFileRef = (value: unknown): value is FileRef =>
  !!value && typeof value === 'object' && typeof (value as FileRef).id === 'string' && typeof (value as FileRef).name === 'string';

/** File refs in a cell value (tolerates a single ref or junk). */
export function fileRefsOf(value: unknown): FileRef[] {
  if (Array.isArray(value)) return value.filter(isFileRef);
  return isFileRef(value) ? [value] : [];
}

/** URL to play/download a file: the local copy while its upload is pending, the server afterwards. */
export function fileUrl(ref: Pick<FileRef, 'id'>): string {
  return objectUrls.get(ref.id) ?? `${REST_BASE}/files/${encodeURIComponent(ref.id)}`;
}

/** The files still uploading (each change of them); the sync indicator counts and lists them. */
export function subscribePendingFiles(listener: (uploads: PendingUpload[]) => void): () => void {
  listeners.add(listener);
  listener([...uploading.values()]);
  return () => { listeners.delete(listener); };
}

/** A file the server can never keep (its address refused or is not an image): told once, then dropped. */
export type FileFailure = { ref: FileRef; sourceUrl: string; reason: string };

export function subscribeFileFailures(listener: (failure: FileFailure) => void): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

/** The request that hands a pending file to the server. */
function uploadRequest(pending: PendingFile): Promise<Response> {
  const path = `${REST_BASE}/files/${encodeURIComponent(pending.ref.id)}`;
  if (pending.blob) {
    return backendFetch(path, {
      method: 'PUT',
      headers: { 'Content-Type': pending.ref.mime_type, 'X-File-Name': encodeURIComponent(pending.ref.name) },
      body: pending.blob,
    });
  }
  return backendFetch(`${path}/from-url`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: pending.sourceUrl, name: pending.ref.name }),
  });
}

/**
 * The server will never take it (asking again would not help): the address's site refused, or it is no image.
 * Not 404 / 405 (a server without this request yet, e.g. not updated): those are asked again, as any failure.
 */
const RETRIED_CLIENT_ERRORS = new Set([404, 405, 408, 429]);
const refusedForGood = (pending: PendingFile, status: number): boolean =>
  !pending.blob && status >= 400 && status < 500 && !RETRIED_CLIENT_ERRORS.has(status);

async function upload(ref: FileRef, sourceUrl?: string): Promise<void> {
  const { id } = ref;
  if (uploading.has(id)) return;
  const shown: PendingUpload = { ref, sourceUrl, since: Date.now(), attempts: 0 };
  uploading.set(id, shown);
  notify();
  let delay = 1000;
  try {
    for (;;) {
      const pending = (await (await db()).get(STORE, id)) as PendingFile | undefined;
      if (!pending) return;
      try {
        const res = await uploadRequest(pending);
        if (refusedForGood(pending, res.status)) {
          const reason = await res.text();
          logger.error({ fileId: id, sourceUrl: pending.sourceUrl, status: res.status, reason }, 'the server cannot keep the image at this address');
          await (await db()).delete(STORE, id);
          failureListeners.forEach((listener) => listener({ ref: pending.ref, sourceUrl: pending.sourceUrl ?? '', reason }));
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        await (await db()).delete(STORE, id);
        return;
      } catch (err) {
        logger.warn({ err, fileId: id, retryInMs: delay }, 'file upload failed; retrying');
        const attempts = (uploading.get(id)?.attempts ?? 0) + 1;
        uploading.set(id, { ...shown, attempts, problem: String(err instanceof Error ? err.message : err) });
        notify();
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      }
    }
  } finally {
    uploading.delete(id);
    notify();
  }
}

/** Keep a picked/dropped file locally and start uploading it; returns the ref to store in the cell. */
export async function addFile(file: File): Promise<FileRef> {
  const ref: FileRef = { id: newId(), name: file.name, mime_type: file.type || 'application/octet-stream', size_bytes: file.size };
  await (await db()).put(STORE, { ref, blob: file } satisfies PendingFile, ref.id);
  objectUrls.set(ref.id, URL.createObjectURL(file));
  void upload(ref);
  return ref;
}

/**
 * `addFile` with the ref at once (a paste must put the image where the caret is, before anything else happens):
 * the file shows from memory right away, and is kept on the device, then uploaded, as with addFile.
 */
export function addFileNow(file: File): FileRef {
  const ref: FileRef = { id: newId(), name: file.name || 'image', mime_type: file.type || 'application/octet-stream', size_bytes: file.size };
  objectUrls.set(ref.id, URL.createObjectURL(file));
  keepPending({ ref, blob: file });
  return ref;
}

/** Keeps a pending file on the device, then uploads it (a paste must not wait for either). */
function keepPending(pending: PendingFile): void {
  void db()
    .then((database) => database.put(STORE, pending, pending.ref.id))
    .then(() => upload(pending.ref, pending.sourceUrl))
    .catch((err: unknown) => logger.error({ err, fileId: pending.ref.id }, 'could not keep a pasted file on this device'));
}

/** A name for an image from its address: the address's last part ("cat.png"), else "image". */
function nameFromUrl(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    return last && last.length <= 80 ? last : 'image';
  } catch {
    return 'image';
  }
}

/**
 * An image copied from a web page (its `<img src>`): a `data:` or `blob:` picture becomes a file at once; a web
 * address shows from the site meanwhile and the server fetches and keeps it (the browser may not read other sites).
 */
export function addImageFromSource(source: string, name?: string): FileRef | null {
  const own = ownFileId(source);
  if (own) return { id: own, name: name?.trim() || 'image', mime_type: 'image/*', size_bytes: 0 };
  if (source.startsWith('data:')) {
    const blob = dataUrlBlob(source);
    return blob ? addFileNow(new File([blob], name || 'image', { type: blob.type })) : null;
  }
  if (!/^https?:\/\//i.test(source)) return null;
  const ref: FileRef = { id: newId(), name: name?.trim() || nameFromUrl(source), mime_type: 'image/*', size_bytes: 0 };
  objectUrls.set(ref.id, source);
  keepPending({ ref, sourceUrl: source });
  return ref;
}

/** The id of a file of this app the address shows (copied from a cell here), else null. */
function ownFileId(source: string): string | null {
  for (const [id, url] of objectUrls) if (url === source) return id;
  const prefix = `${REST_BASE}/files/`;
  if (!source.startsWith(prefix)) return null;
  const id = decodeURIComponent(source.slice(prefix.length));
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
}

/** The picture in a `data:image/…;base64,…` address (null for other addresses). */
function dataUrlBlob(source: string): Blob | null {
  const match = /^data:(image\/[\w.+-]+)(;base64)?,(.*)$/is.exec(source);
  if (!match) return null;
  try {
    const [, type, base64, data] = match;
    const text = base64 ? atob(data) : decodeURIComponent(data);
    const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0));
    return new Blob([bytes], { type });
  } catch (err) {
    logger.error({ err }, 'a pasted picture could not be read');
    return null;
  }
}

/** The pictures (`<img src>`) in copied HTML, in order, with their names (alt text). */
export function clipboardImageSources(data: DataTransfer | null): { source: string; name: string }[] {
  const html = data?.getData('text/html') ?? '';
  if (!/<img\b/i.test(html)) return [];
  const page = new DOMParser().parseFromString(html, 'text/html');
  return [...page.querySelectorAll('img[src]')].map((image) => ({ source: image.getAttribute('src') ?? '', name: image.getAttribute('alt') ?? '' }));
}

/** Image files on a clipboard (a screenshot, an image copied in a browser or an image editor). */
export function clipboardImages(data: DataTransfer | null): File[] {
  return data ? [...data.files].filter((file) => file.type.startsWith('image/')) : [];
}

/** Where cell text points at an uploaded file: `![name](files/<id>)` (portable: no host in the text). */
export const FILE_LINK_PREFIX = 'files/';

/** The link that shows uploaded image `id` inline in cell text: `![name](files/<id>)`, with a width `![name|240](files/<id>)`. */
export const imageLink = (name: string, id: string, width?: number): string =>
  `![${name.replace(/[[\]\n|]/g, ' ')}${width ? `|${width}` : ''}](${FILE_LINK_PREFIX}${id})`;

/** Image links in cell text; group 1: the name (and width, see imageNameAndWidth), group 2: the file id (a nanoid). */
export const imageLinkPattern = (): RegExp => new RegExp(`!\\[([^\\]\\n]*)\\]\\(${FILE_LINK_PREFIX}([A-Za-z0-9_-]+)\\)`, 'g');

/** Resume uploads left over from a previous session (crash, closed tab, offline). */
export async function resumePendingUploads(): Promise<void> {
  try {
    const store = (await db()).transaction(STORE).store;
    for (const id of (await store.getAllKeys()) as string[]) {
      const pending = (await (await db()).get(STORE, id)) as PendingFile | undefined;
      if (pending && !objectUrls.has(id)) objectUrls.set(id, pending.blob ? URL.createObjectURL(pending.blob) : pending.sourceUrl ?? '');
      if (pending) void upload(pending.ref, pending.sourceUrl);
    }
  } catch (err) {
    logger.error({ err }, 'resume pending file uploads failed');
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
