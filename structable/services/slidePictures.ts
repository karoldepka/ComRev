/**
 * Pictures behind the slides of a slideshow, made from each node's name by Pollinations.ai: free, no account or key,
 * an image URL per prompt (https://pollinations.ai). The name's words are sent there, so the slideshow only asks for
 * pictures when they are switched on (and says so). The same name and variant give the same picture (fixed seed),
 * which the browser then keeps in its cache.
 */

const PICTURE_SERVICE = 'https://image.pollinations.ai/prompt/';
/** Long names are cut: a picture needs the gist, and a URL has a limit. */
const MAX_PROMPT_WORDS_LENGTH = 300;
const STYLE = 'calm inspiring background art, soft light, gentle colours, no text, no letters';

export type PictureSize = { width: number; height: number };

/** A seed from the node's id and the variant asked for ("Another picture"): the same inputs, the same number. */
export function pictureSeed(rowId: string, variant: number): number {
  let hash = 2166136261;
  for (const char of rowId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash >>> 0) + variant * 7919) % 1_000_000_000;
}

/** A picture's size for a screen: landscape or portrait like it, no larger than the service makes them well. */
export function pictureSizeFor(screenWidth: number, screenHeight: number): PictureSize {
  return screenHeight > screenWidth ? { width: 720, height: 1280 } : { width: 1280, height: 720 };
}

/** The picture for a slide whose name reads `text`; null when there are no words to paint. */
export function slidePictureUrl(text: string, rowId: string, variant: number, size: PictureSize): string | null {
  const words = text.replace(/\s+/g, ' ').trim().slice(0, MAX_PROMPT_WORDS_LENGTH);
  if (!words) return null;
  const query = new URLSearchParams({
    width: String(size.width),
    height: String(size.height),
    seed: String(pictureSeed(rowId, variant)),
    nologo: 'true',
  });
  return `${PICTURE_SERVICE}${encodeURIComponent(`${words}. ${STYLE}`)}?${query}`;
}
