import { allows, type Access } from './access';
import { localStore } from './localStore';

/**
 * Columns and rows a visitor hides: someone not signed in, on a table they may not edit. The server keeps such lists
 * for the people it knows, so a visitor's stay on their device.
 */
export type HiddenKind = 'columns' | 'rows';

export const isVisitor = (signedOut: boolean, access: Access): boolean => signedOut && !allows(access, 'edit');

export const hiddenHere = (kind: HiddenKind): string[] => localStore.getHiddenHere(kind);

export function hideHere(kind: HiddenKind, id: string): void {
  const hidden = hiddenHere(kind);
  if (!hidden.includes(id)) localStore.setHiddenHere(kind, [...hidden, id]);
}

/** Shows it again; false: it was not hidden here. */
export function showHere(kind: HiddenKind, id: string): boolean {
  const hidden = hiddenHere(kind);
  if (!hidden.includes(id)) return false;
  localStore.setHiddenHere(kind, hidden.filter((other) => other !== id));
  return true;
}
