import { getCommonBounds } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { BORDER_ELEMENT_ID } from './boardElements';

export type ScenePoint = { x: number; y: number };

const isFrame = (element: ExcalidrawElement): boolean => element.type === 'frame' || element.type === 'magicframe';

/**
 * The object at a point of the board: the topmost there, a frame only where nothing in it is. `tolerance`: how far
 * beside it still counts (a thin line would be hard to hit).
 */
export function elementAt(
  elements: readonly ExcalidrawElement[], { x, y }: ScenePoint, tolerance: number,
  boundsOf: (element: ExcalidrawElement) => readonly [number, number, number, number] = (element) => getCommonBounds([element]),
): ExcalidrawElement | undefined {
  const isHit = (element: ExcalidrawElement) => {
    if (element.isDeleted || element.id === BORDER_ELEMENT_ID) return false;
    const [left, top, right, bottom] = boundsOf(element);
    return x >= left - tolerance && x <= right + tolerance && y >= top - tolerance && y <= bottom + tolerance;
  };
  const hits = elements.filter(isHit);
  return hits.filter((element) => !isFrame(element)).at(-1) ?? hits.at(-1);
}
