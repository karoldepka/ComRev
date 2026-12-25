import { describe, expect, it } from 'vitest';
import { BADGE_SIZE, glyphPlace, iconPlace, initialPlace, type GlyphPlace, type Ink } from './glyphPlace';

/** The room left around what is seen of a text written at `place`. */
const roomAround = (ink: Ink, { x, y, fontSize }: GlyphPlace) => ({
  left: x + ink.left * fontSize,
  right: BADGE_SIZE - (x + ink.right * fontSize),
  above: y - ink.top * fontSize,
  below: BADGE_SIZE - (y - ink.bottom * fontSize),
});

describe('the place of a letter or an emoji in a badge', () => {
  it('an initial has a quarter of the badge above its capitals and a quarter below, in any font', () => {
    for (const capitalHeight of [0.66, 0.7, 0.73]) {
      const letter = { left: -0.4, right: 0.4, top: capitalHeight, bottom: 0 };
      const { above, below } = roomAround(letter, initialPlace(letter, capitalHeight));
      expect(above).toBeCloseTo(4);
      expect(below).toBeCloseTo(4);
    }
  });

  it('an initial seen left or right of its middle (L, J) is moved back', () => {
    const letter = { left: -0.2, right: 0.26, top: 0.7, bottom: 0 };
    const { left, right } = roomAround(letter, initialPlace(letter, 0.7));
    expect(left).toBeCloseTo(right);
  });

  it('a tail below the line (Q) leaves the initial on the line of the others', () => {
    const plain = { left: -0.35, right: 0.35, top: 0.71, bottom: -0.01 };
    expect(initialPlace({ ...plain, bottom: -0.2 }, 0.7)).toEqual(initialPlace(plain, 0.7));
  });

  it('an emoji has as much room above as below, and left as right', () => {
    const emoji = { left: -0.45, right: 0.43, top: 0.86, bottom: -0.16 };
    const { left, right, above, below } = roomAround(emoji, iconPlace(emoji));
    expect(left).toBeCloseTo(right);
    expect(above).toBeCloseTo(below);
  });

  it('an icon wider than the badge is made smaller, not cut', () => {
    const wide = { left: -1.2, right: 1.2, top: 0.8, bottom: -0.1 };
    const { left, right } = roomAround(wide, iconPlace(wide));
    expect(left).toBeCloseTo(0);
    expect(right).toBeCloseTo(0);
  });

  it('where nothing can be measured, text stands as capitals usually do', () => {
    expect(glyphPlace('M', 'initial')).toMatchObject({ x: 8, y: 12 });
    expect(glyphPlace('📦', 'icon').x).toBe(8);
  });
});
