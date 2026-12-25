import { pageAt } from './nodeAddress';

/** Whether the page on screen can show that address without loading a page (see components/PageAtAddress.tsx). */
export const isShownInPlace = (address: string): boolean =>
  pageAt(window.location.pathname) !== null && pageAt(new URL(address, window.location.href).pathname) !== null;

/** Goes to a page of the app: at once and offline too. `replace`: in place of this one in the browser's history. */
export function goTo(address: string, { replace = false }: { replace?: boolean } = {}): void {
  if (!isShownInPlace(address)) {
    if (replace) window.location.replace(address);
    else window.location.assign(address);
  } else if (replace) window.history.replaceState(null, '', address);
  else window.history.pushState(null, '', address);
}
