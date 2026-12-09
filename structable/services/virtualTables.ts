/** Tables shown in the app but never stored: their rows are made on the device (e.g. the columns setup). */

/** The columns setup of table X is the virtual table `__columns__:X` (one row per column of X). */
export const COLUMNS_SETUP_PREFIX = '__columns__:';

export function isVirtualTableId(tableId: string): boolean {
  return tableId.startsWith(COLUMNS_SETUP_PREFIX);
}
