import { describe, expect, it } from 'vitest';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { changedFields, sameJson, type BoardItem } from '../../services/boards';
import { elementOfItem, fieldsOfElement } from './boardElements';

const rectangleLook = {
  id: 'element_1', type: 'rectangle', angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid',
  strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: { type: 3 },
  seed: 42, boundElements: [], link: null, locked: false,
};

const item = (look: Record<string, unknown>, name: string): BoardItem => ({
  id: 'node_1', name, x: 10, y: 20, width: 150, height: 120, look, nodeId: null, tableId: null,
});

/** What a page shows of an item and would save of it, untouched. */
const shownFields = (board: BoardItem) => fieldsOfElement(elementOfItem(board) as ExcalidrawElement, '');

describe('a board shown untouched saves nothing', () => {
  it('an unnamed shape keeps its look as stored', () => {
    const stored = item(rectangleLook, 'Rectangle');
    expect(changedFields(stored, shownFields(stored))).toEqual({});
  });

  it('a named shape keeps its look as stored', () => {
    const stored = item({ ...rectangleLook, customData: { name: 'Idea' } }, 'Idea');
    expect(changedFields(stored, shownFields(stored))).toEqual({});
  });

  it('a look with its keys in another order is no change', () => {
    const reordered = Object.fromEntries(Object.entries(rectangleLook).reverse());
    expect(sameJson(rectangleLook, reordered)).toBe(true);
    expect(changedFields(item(rectangleLook, 'Rectangle'), item(reordered, 'Rectangle'))).toEqual({});
  });

  it('a changed colour is a change', () => {
    const changed = { ...rectangleLook, strokeColor: '#f97316' };
    expect(Object.keys(changedFields(item(rectangleLook, 'Rectangle'), item(changed, 'Rectangle')))).toEqual(['look']);
  });
});
