import { describe, expect, it } from 'vitest';
import { floatingPlace } from './cellEditorPlacement';

/** A phone: 390 wide; the visible part from 0 to 700 (a bar or the keyboard below). */
const phone = { top: 0, bottom: 700, width: 390 };

describe('a floating cell editor (a phone’s) stays over its cell and in sight', () => {
  it('a cell in sight: right over it, at least 260 wide', () => {
    expect(floatingPlace({ top: 300, left: 40, width: 120, height: 40 }, 100, phone)).toEqual({ top: 300, left: 40, width: 260, maxHeight: 684 });
  });

  it('a cell low on the screen (under a toolbar, or where the keyboard opens): lifted just enough to show whole', () => {
    expect(floatingPlace({ top: 650, left: 40, width: 300, height: 40 }, 120, phone).top).toBe(700 - 8 - 120);
  });

  it('a cell scrolled up under the top bars: kept below the top of what is visible', () => {
    expect(floatingPlace({ top: -50, left: 40, width: 300, height: 40 }, 100, { ...phone, top: 30 }).top).toBe(38);
  });

  it('a wide cell or one reaching off the right edge: kept within the screen', () => {
    const spot = floatingPlace({ top: 100, left: 200, width: 600, height: 40 }, 100, phone);
    expect(spot.left).toBe(8);
    expect(spot.left + spot.width).toBe(382);
  });

  it('more text than fits: as tall as what is visible, scrolling inside', () => {
    const spot = floatingPlace({ top: 100, left: 8, width: 300, height: 40 }, 2000, phone);
    expect(spot).toMatchObject({ top: 8, maxHeight: 684 });
  });
});
