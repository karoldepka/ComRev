import { settings$ } from './settings';
import logger from '../utils/logger';

/** What counts as an item to tap: a table cell of a row, a link to an item, a breadcrumb crumb, a pin. */
const ITEM_SELECTOR = 'tr[data-path-key] > td, .item-link, .node-breadcrumb-item, .toolbar-pin';

let audio: AudioContext | null = null;

/** A soft, short click (synthesized: nothing to download, works offline). */
function playTap(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    const now = audio.currentTime;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.type = 'triangle';
    tone.frequency.setValueAtTime(1600, now);
    tone.frequency.exponentialRampToValueAtTime(700, now + 0.03);
    volume.gain.setValueAtTime(0.06, now);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
    tone.connect(volume).connect(audio.destination);
    tone.start(now);
    tone.stop(now + 0.06);
  } catch (error) {
    logger.warn({ error: String(error) }, 'tap sound: could not play');
  }
}

function onPointerDown(event: PointerEvent): void {
  if (!event.isPrimary || event.button !== 0) return;
  if (event.target instanceof Element && event.target.closest(ITEM_SELECTOR)) playTap();
}

let installed = false;

/** Plays the tap sound on items while the setting is on (call once; safe to call again). */
export function installTapSound(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  settings$.subscribe((settings) => {
    if (settings.tapSound) document.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    else document.removeEventListener('pointerdown', onPointerDown, { capture: true });
  });
}

/** Lets the setting be heard as it is switched on. */
export const previewTapSound = playTap;
