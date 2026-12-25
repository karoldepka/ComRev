import type { ApiTable } from '../types/table';
import { backendFetch, REST_BASE } from './apiBase';
import { localStore } from './localStore';

const SETUP_PATH = '/own';

/**
 * Takes the code of a setup link out of the address and keeps it on this device until it is used. Signing in comes in
 * between: it would lose what is after the `#`, and tell the address to the sign-in service.
 */
export function keepSetupCode(): void {
  const [, code] = /^#([0-9a-f]+)$/.exec(window.location.hash) ?? [];
  if (window.location.pathname !== SETUP_PATH || !code) return;
  localStore.setSetupCode(code);
  window.history.replaceState(window.history.state, '', SETUP_PATH);
}

/** Tables that belong to nobody: in the list, and open to everyone. (One opened to everyone by its owner is in nobody else's list.) */
export const withoutOwner = (tables: readonly ApiTable[]): ApiTable[] =>
  tables.filter((table) => table.my_level !== 'owner' && table.public_level !== undefined && table.public_level !== 'none');

/**
 * Makes whoever is signed in the owner of everything nobody owns. Those tables are then theirs alone, but for `openIds`:
 * those stay open to anyone with the link. Returns how many tables, classes and nodes it is.
 */
export async function takeOver(openIds: readonly string[]): Promise<number> {
  const code = localStore.getSetupCode();
  if (!code) throw new Error('this address has no code: open the whole link that the server printed');
  const response = await backendFetch(`${REST_BASE}/ownership`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, open_ids: openIds }),
  });
  if (!response.ok) throw new Error(`Could not take it over (${response.status}): ${await response.text()}`);
  localStore.setSetupCode(null);
  return ((await response.json()) as { owned: number }).owned;
}
