/**
 * Where to write a letter or an emoji so that what is seen of it stands in the middle of a badge. Text centred as
 * text does not: a line has more room above its capitals than below them, and every letter its own room at its sides.
 */

/** A badge's own units (its SVG is BADGE_SIZE wide and tall), whatever size it is shown in. */
export const BADGE_SIZE = 16;
const MIDDLE = BADGE_SIZE / 2;
/** An initial's capitals take half of the badge's height: a quarter stays free above them and a quarter below. */
const CAPITAL_HEIGHT = BADGE_SIZE / 2;
/** The font size of an icon, which emoji fill the badge at. */
const ICON_FONT_SIZE = 15.2;
/** How tall capitals are in most fonts, in parts of the font size: where text cannot be measured. */
const USUAL_CAPITAL_HEIGHT = 0.7;

/** What is seen of a text, in parts of its font size: from the middle of its width, and up from the line it stands on. */
export type Ink = { left: number; right: number; top: number; bottom: number };

/** Where the text goes: the middle of its width (text-anchor: middle), its line, and its size. */
export type GlyphPlace = { x: number; y: number; fontSize: number };

const middle = (from: number, to: number): number => (from + to) / 2;

/** An initial: capitals of one height on one line, so the badges of a list match; only sideways by what is seen. */
export function initialPlace(ink: Ink | null, capitalHeight: number = USUAL_CAPITAL_HEIGHT): GlyphPlace {
  const fontSize = CAPITAL_HEIGHT / capitalHeight;
  return { x: MIDDLE - (ink ? middle(ink.left, ink.right) * fontSize : 0), y: MIDDLE + CAPITAL_HEIGHT / 2, fontSize };
}

/** An icon (an emoji, or any other text): the middle of what is seen in the middle, smaller where it would stick out. */
export function iconPlace(ink: Ink | null): GlyphPlace {
  if (!ink) return { x: MIDDLE, y: MIDDLE + middle(0, USUAL_CAPITAL_HEIGHT) * ICON_FONT_SIZE, fontSize: ICON_FONT_SIZE };
  const fontSize = Math.min(ICON_FONT_SIZE, BADGE_SIZE / Math.max(ink.right - ink.left, ink.top - ink.bottom));
  return { x: MIDDLE - middle(ink.left, ink.right) * fontSize, y: MIDDLE + middle(ink.bottom, ink.top) * fontSize, fontSize };
}

/** Large, for exact numbers. */
const MEASURED_FONT_SIZE = 100;
/** As `.class-badge-initial` writes it (app/globals.css). */
const INITIAL_WEIGHT = 700;

let canvas: CanvasRenderingContext2D | null | undefined;

/** The ink of `text` in the page's font; null where nothing can be measured (on the server), or nothing is seen. */
function inkOf(text: string, weight: number): Ink | null {
  if (typeof document === 'undefined') return null;
  canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return null;
  canvas.font = `${weight} ${MEASURED_FONT_SIZE}px ${getComputedStyle(document.body).fontFamily}`;
  canvas.textAlign = 'center';
  const metrics = canvas.measureText(text);
  const ink = {
    left: -metrics.actualBoundingBoxLeft / MEASURED_FONT_SIZE,
    right: metrics.actualBoundingBoxRight / MEASURED_FONT_SIZE,
    top: metrics.actualBoundingBoxAscent / MEASURED_FONT_SIZE,
    bottom: -metrics.actualBoundingBoxDescent / MEASURED_FONT_SIZE,
  };
  return ink.right > ink.left && ink.top > ink.bottom ? ink : null;
}

const measuredPlace = (text: string, kind: 'initial' | 'icon'): GlyphPlace => (kind === 'icon'
  ? iconPlace(inkOf(text, 400))
  : initialPlace(inkOf(text, INITIAL_WEIGHT), inkOf('H', INITIAL_WEIGHT)?.top));

/** Asked again for every badge drawn; there are only as many as there are classes. */
const places = new Map<string, GlyphPlace>();

/** Where to write `text` in a badge. */
export function glyphPlace(text: string, kind: 'initial' | 'icon'): GlyphPlace {
  const key = `${kind}:${text}`;
  const known = places.get(key);
  if (known) return known;
  const place = measuredPlace(text, kind);
  places.set(key, place);
  return place;
}
