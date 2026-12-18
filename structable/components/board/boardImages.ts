import type { ExcalidrawElement, ExcalidrawImageElement, FileId } from '@excalidraw/excalidraw/element/types';
import type { BinaryFiles, DataURL, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { addImageFromSource, fileUrl, isFileRef, type FileRef } from '../../services/fileStore';
import logger from '../../utils/logger';

/**
 * Pictures on a board. Excalidraw keeps a picture's bytes apart from its shape; here the bytes go to the app's file
 * store (kept on this device at once, then uploaded) and the shape keeps the file's reference, so every window that
 * shows the board, now or later, loads the picture from it.
 */

const isImage = (element: ExcalidrawElement): element is ExcalidrawImageElement => element.type === 'image' && !element.isDeleted;

/** The stored file of a picture, once it has one. */
export function storedFileOf(element: ExcalidrawElement): FileRef | null {
  const file: unknown = element.customData?.['file'];
  return isFileRef(file) ? file : null;
}

/** Each picture just added here (bytes in Excalidraw only) stored as a file: what its shape gets to remember it. */
export function storeNewPictures(elements: readonly ExcalidrawElement[], files: BinaryFiles): Map<string, Partial<ExcalidrawElement>> {
  const patches = new Map<string, Partial<ExcalidrawElement>>();
  for (const element of elements) {
    if (!isImage(element) || !element.fileId || storedFileOf(element)) continue;
    const picture = files[element.fileId];
    if (!picture?.dataURL) continue;
    const file = addImageFromSource(picture.dataURL, `board picture.${picture.mimeType.split('/')[1] ?? 'png'}`);
    if (!file) {
      logger.error({ elementId: element.id, mimeType: picture.mimeType }, 'board: a picture could not be stored');
      continue;
    }
    patches.set(element.id, { customData: { ...element.customData, file }, status: 'saved' } as Partial<ExcalidrawElement>);
  }
  return patches;
}

const loading = new Set<string>();

async function dataAddressOf(blob: Blob): Promise<DataURL> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as DataURL);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Loads the pictures the board shows but this window lacks (drawn elsewhere, or before a reload). */
export function loadMissingPictures(excalidraw: ExcalidrawImperativeAPI, elements: readonly ExcalidrawElement[]): void {
  const have = excalidraw.getFiles();
  for (const element of elements) {
    if (!isImage(element)) continue;
    const file = storedFileOf(element);
    if (!file || !element.fileId || have[element.fileId] || loading.has(element.fileId)) continue;
    const fileId: FileId = element.fileId;
    loading.add(fileId);
    const started = performance.now();
    fetch(fileUrl(file))
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.blob();
      })
      .then(dataAddressOf)
      .then((dataURL) => {
        excalidraw.addFiles([{ id: fileId, dataURL, mimeType: (file.mime_type.startsWith('image/') && file.mime_type !== 'image/*' ? file.mime_type : 'image/png') as never, created: Date.now() }]);
        logger.info({ fileId: file.id, ms: Math.round(performance.now() - started) }, 'board: picture loaded');
      })
      .catch((error: unknown) => logger.warn({ error: String(error), fileId: file.id }, 'board: a picture could not be loaded; tried again when the board changes'))
      .finally(() => loading.delete(fileId));
  }
}
