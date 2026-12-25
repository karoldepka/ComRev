// What is seen, read off the pixels: whether pictures differ, and the room between a text and the box it stands in
// (the pixels that change when only the text, or all of the element, is made invisible; browsers paint boxes on whole
// pixels of the screen: up to one off their layout).

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atRest } from './harness.mjs';

/** Of 255: graphics cards round the same colour a step up or down from one picture to the next; nobody sees that. */
const ROUNDING = 3;

/** How many of `pictures` (screenshots of one size) differ from all those before them; 1: all look the same. */
export const differentPictures = (page, pictures) => page.evaluate(async ({ all, rounding }) => {
  const pixelsOf = async (picture) => {
    const image = new Image();
    image.src = `data:image/png;base64,${picture}`;
    await image.decode();
    const context = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d');
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  };
  const seen = [];
  for (const pixels of await Promise.all(all.map(pixelsOf))) {
    const looksLike = (other) => pixels.every((value, at) => Math.abs(value - other[at]) <= rounding);
    if (!seen.some(looksLike)) seen.push(pixels);
  }
  return seen.length;
}, { all: pictures.map((picture) => picture.toString('base64')), rounding: ROUNDING });

/** Beyond the box, for letters reaching out of it. */
const MARGIN = 4;

/**
 * Runs in the page: the room, in CSS px, between what is seen of the text and the edges of the box as painted (where
 * nothing but the text is: as laid out, `box`).
 */
async function roomAroundChange({ written, blank, hidden, box, clip }) {
  const pixelsOf = async (picture) => {
    const image = new Image();
    image.src = `data:image/png;base64,${picture}`;
    await image.decode();
    const context = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d');
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height);
  };
  const pictures = await Promise.all([written, blank, hidden].map(pixelsOf));
  const { width, height } = pictures[0];
  const scale = width / clip.width;
  // Smoothed edges: the outermost pixels count by how much of them is covered.
  const ends = (changes) => {
    const most = Math.max(...changes);
    if (most === 0) return null;
    const seen = (change) => change > most / 10;
    const [first, last] = [changes.findIndex(seen), changes.findLastIndex(seen)];
    return [first + 1 - changes[first] / most, last + changes[last] / most].map((edge) => edge / scale);
  };
  /** The edges of what differs between two pictures, up to `reach` CSS px from the box; null: nothing does. */
  const changed = (before, after, reach) => {
    const columns = new Array(width).fill(0);
    const lines = new Array(height).fill(0);
    const within = (at, from, length) => at / scale >= from - reach && (at + 1) / scale <= from + length + reach;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (!within(y, box.y - clip.y, box.height) || !within(x, box.x - clip.x, box.width)) continue;
        const at = 4 * (y * width + x);
        const change = Math.max(...[0, 1, 2].map((channel) => Math.abs(before.data[at + channel] - after.data[at + channel])));
        columns[x] = Math.max(columns[x], change);
        lines[y] = Math.max(lines[y], change);
      }
    }
    const [across, down] = [ends(columns), ends(lines)];
    return across && down && { left: across[0], right: across[1], top: down[0], bottom: down[1] };
  };
  const text = changed(pictures[0], pictures[1], 4);
  if (!text) throw new Error('no text is seen here');
  const painted = changed(pictures[1], pictures[2], 1.5)
    ?? { left: box.x - clip.x, right: box.x - clip.x + box.width, top: box.y - clip.y, bottom: box.y - clip.y + box.height };
  const round = (value) => Math.round(value * 100) / 100;
  return {
    above: round(text.top - painted.top), below: round(painted.bottom - text.bottom),
    left: round(text.left - painted.left), right: round(painted.right - text.right),
  };
}

/** The room ({ above, below, left, right }, CSS px) between what is seen of the text and the edges of its (first line's) box. */
export async function roomAroundText(locator) {
  const page = locator.page();
  await locator.scrollIntoViewIfNeeded();
  await atRest(page);
  // Colours that swing (styled text) would make the whole box differ from picture to picture; so would a layer of its
  // own, which the browser may place a pixel lower once its letters are invisible.
  const still = await page.addStyleTag({ content: '*, ::before, ::after { animation: none !important; transition: none !important; will-change: auto !important; }' });
  const moving = await page.evaluate(() => document.getAnimations().filter((each) => each.playState === 'running').map((each) => each.animationName ?? each.id));
  if (moving.length > 0) throw new Error(`can't measure what still moves: ${moving.join(', ')}`);
  const box = await locator.evaluate((element) => {
    const { x, y, width, height } = element.getClientRects()[0];
    return { x, y, width, height };
  });
  const [x, y] = [Math.floor(box.x) - MARGIN, Math.floor(box.y) - MARGIN];
  const clip = { x, y, width: Math.ceil(box.x + box.width) + MARGIN - x, height: Math.ceil(box.y + box.height) + MARGIN - y };
  const picture = async () => (await page.screenshot({ clip })).toString('base64');
  /** A picture with these styles on the element, taken off again. */
  const pictureWith = async (styles) => {
    await locator.evaluate((element, all) => { for (const [name, value] of all) element.style.setProperty(name, value, 'important'); }, styles);
    const taken = await picture();
    await locator.evaluate((element, all) => { for (const [name] of all) element.style.removeProperty(name); }, styles);
    return taken;
  };
  const written = await picture();
  const blank = await pictureWith([['-webkit-text-fill-color', 'transparent'], ['fill', 'transparent']]);
  const hidden = await pictureWith([['visibility', 'hidden']]);
  await still.evaluate((style) => style.remove());
  // To look at what was measured: E2E_PICTURES=<a folder>.
  if (process.env.E2E_PICTURES) {
    for (const [name, taken] of Object.entries({ written, blank, hidden })) {
      writeFileSync(join(process.env.E2E_PICTURES, `structable-ink-${name}.png`), Buffer.from(taken, 'base64'));
    }
  }
  return page.evaluate(roomAroundChange, { written, blank, hidden, box, clip });
}

/** The room as words, for a check's details. */
export const roomText = ({ above, below, left, right }) => `above ${above} below ${below}, left ${left} right ${right}`;
