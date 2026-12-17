import { imageLink, imageLinkPattern } from '../services/fileStore';

/**
 * How wide a picture in cell text shows: a number after its name in its link, `![cat|240](files/<id>)` (as Obsidian
 * writes it). None: as large as fits the usual thumbnail. Its height follows, so the proportions stay.
 */

const WIDTH_LIMITS = { min: 24, max: 1600 };

export const clampImageWidth = (width: number): number =>
  Math.round(Math.min(WIDTH_LIMITS.max, Math.max(WIDTH_LIMITS.min, width)));

/** The name and the width (if any) written in an image link. */
export function imageNameAndWidth(written: string): { name: string; width?: number } {
  const [, name, width] = /^(.*)\|(\d{1,5})$/.exec(written) ?? [];
  return width === undefined ? { name: written } : { name, width: clampImageWidth(Number(width)) };
}

/** Gives a picture on screen its width (undefined: the usual thumbnail again). */
export function showImageWidth(image: HTMLImageElement, width: number | undefined): void {
  if (width === undefined) image.removeAttribute('width');
  else image.setAttribute('width', String(clampImageWidth(width)));
}

/** The width a picture on screen was given, if any. */
export const shownImageWidth = (image: HTMLImageElement | null): number | undefined =>
  Number(image?.getAttribute('width')) || undefined;

/** `text` with the width of the picture of file `fileId` changed (the `index`-th one, when it is there more than once). */
export function withImageWidth(text: string, fileId: string, index: number, width: number | undefined): string {
  let seen = 0;
  return text.replace(imageLinkPattern(), (link, written: string, id: string) => {
    if (id !== fileId || seen++ !== index) return link;
    return imageLink(imageNameAndWidth(written).name, id, width);
  });
}
