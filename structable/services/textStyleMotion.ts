import { TEXT_STYLES } from '../utils/textStyles';

/** More styled texts than this on the page: only those pointed at, or on a slide, move (`html.many-text-styles` in globals.css). */
const MOVING_LIMIT = 300;
const RECOUNT_DELAY_MS = 300;

/**
 * Keeps the page fast however many styled texts it shows: each one moving is a layer of its own for the browser
 * (measured while scrolling: 73 frames a second with 400, 38 with 1,000, 101 with none moving). Returns how to stop.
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
