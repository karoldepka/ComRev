import { describe, expect, it, vi } from 'vitest';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { BORDER_ELEMENT_ID } from './boardElements';
import { elementAt } from './boardPick';

vi.mock('@excalidraw/excalidraw', () => ({ getCommonBounds: () => [0, 0, 0, 0] }));

const element = (id: string, [x, y, width, height]: number[], more: Partial<ExcalidrawElement> = {}) =>
  ({ id, type: 'rectangle', x, y, width, height, isDeleted: false, ...more }) as ExcalidrawElement;
const boundsOf = (each: ExcalidrawElement) => [each.x, each.y, each.x + each.width, each.y + each.height] as const;

describe('the object at a point of a board', () => {
  const board = [
    element(BORDER_ELEMENT_ID, [-100, -100, 900, 900]),
    element('below', [0, 0, 100, 100]),
    element('above', [50, 50, 100, 100]),
    element('gone', [0, 0, 500, 500], { isDeleted: true }),
    element('line', [300, 300, 200, 0]),
    element('frame', [-20, -20, 400, 200], { type: 'frame' } as Partial<ExcalidrawElement>),
  ];
  const at = (x: number, y: number) => elementAt(board, { x, y }, 4, boundsOf)?.id;

  it('is the topmost one', () => {
    expect([at(10, 10), at(75, 75), at(140, 140)]).toEqual(['below', 'above', 'above']);
  });
  it('is a frame only where nothing in it is', () => {
    expect([at(250, 20), at(-10, -10)]).toEqual(['frame', 'frame']);
  });
  it('is a thin line also a little beside it, never the border or what was taken off', () => {
    expect([at(400, 303), at(400, 310), at(450, 450)]).toEqual(['line', undefined, undefined]);
  });
});
