/**
 * Each device has its own presentation configuration for a table: column
 * widths, order, sort, filters, page size and cell height already live in
 * this device's local storage (services/localStore.ts). Hidden attributes
 * were the odd one out — kept on the server per person, so hiding an
 * attribute on the phone hid it on the desktop too.
 *
 * The split: shared view definitions (summaries, pivots, validation rules,
 * colours, number formats, child classes) stay synced as before; how this
 * device lays the table out is this device's. For hidden attributes the
 * synced list becomes the fallback a device starts from: until this device
 * hides or shows something itself, it follows the synced list (existing
 * setups keep working); from then on its own list wins here and hiding
 * here no longer rewrites the synced list.
 */

/** A device's own value when it has one, else the shared/default one. */
export function deviceValue<T>(deviceOverride: T | null | undefined, sharedOrDefault: T): T {
  return deviceOverride ?? sharedOrDefault;
}

/** Hidden attributes as this device shows them: its own list, else the synced fallback. */
export function hiddenColumnsForDevice(deviceOverride: string[] | null, synced: string[]): string[] {
  return deviceValue(deviceOverride, synced);
}

/** Whether a synced hidden-attribute change applies here (only while this device has no list of its own). */
export function followsSyncedHidden(deviceOverride: string[] | null): boolean {
  return deviceOverride === null;
}

/** Cell height cap a device starts with: phones show fewer lines, the editor still shows everything. */
export const TOUCH_DEFAULT_MAX_CELL_LINES = 3;

export function defaultMaxCellLines(touchLayout: boolean, desktopDefault: number): number {
  return touchLayout ? TOUCH_DEFAULT_MAX_CELL_LINES : desktopDefault;
}
