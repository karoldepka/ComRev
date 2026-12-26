import { describe, expect, it } from 'vitest';
import {
  defaultMaxCellLines,
  deviceValue,
  followsSyncedHidden,
  hiddenColumnsForDevice,
  TOUCH_DEFAULT_MAX_CELL_LINES,
} from './deviceViewConfig';

describe('device view configuration', () => {
  it('a device override wins over the shared/default value', () => {
    expect(deviceValue(['a'], ['b'])).toEqual(['a']);
    expect(deviceValue(3, 8)).toBe(3);
  });

  it('without an override the shared/default value applies (existing setups migrate as the fallback)', () => {
    expect(deviceValue(null, ['b'])).toEqual(['b']);
    expect(deviceValue(undefined, 8)).toBe(8);
  });

  it('an empty device list is a real choice: nothing hidden here, whatever is synced', () => {
    expect(hiddenColumnsForDevice([], ['a', 'b'])).toEqual([]);
    expect(followsSyncedHidden([])).toBe(false);
  });

  it('a device with no list of its own follows the synced hidden attributes', () => {
    expect(hiddenColumnsForDevice(null, ['a'])).toEqual(['a']);
    expect(followsSyncedHidden(null)).toBe(true);
  });

  it('phones start with a lower cell height cap than desktops', () => {
    expect(defaultMaxCellLines(true, 8)).toBe(TOUCH_DEFAULT_MAX_CELL_LINES);
    expect(defaultMaxCellLines(false, 8)).toBe(8);
  });
});
