import { TEXT_STYLES } from '../utils/textStyles';

/** More styled texts than this on the page: only those pointed at move (`html.many-text-styles` in globals.css). */
const MOVING_LIMIT = 150;
const RECOUNT_DELAY_MS = 300;

/**
 * Keeps the page fast however many styled texts it shows: each step of their animation repaints them all (measured
 * with 400: 4 frames a second; with 100: no difference). Returns how to stop.
 */
export function limitTextStyleMotion(): () => void {
  // Live collections: reading their length costs next to nothing.
  const shown = TEXT_STYLES.map((style) => document.getElementsByClassName(style.className));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const recount = () => {
    timer = undefined;
    const count = shown.reduce((sum, texts) => sum + texts.length, 0);
    document.documentElement.classList.toggle('many-text-styles', count > MOVING_LIMIT);
  };
  recount();
  const observer = new MutationObserver(() => { timer ??= setTimeout(recount, RECOUNT_DELAY_MS); });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    clearTimeout(timer);
  };
}
