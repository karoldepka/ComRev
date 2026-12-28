'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { CaptureUpdateAction, getSceneVersion, newElementWith, restoreElements, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { DesignChange } from './BoardDesign';
import type { FramePreset } from './BoardTools';
import { newId } from '../../utils/ids';
import { arrangeShifts, withBelongings, type Arrangement } from './boardArrange';
import { elementAt } from './boardPick';

export type BoardScene = { elements: readonly ExcalidrawElement[]; selectedIds: ReadonlySet<string>; grid: boolean; snap: boolean };

const EMPTY_SCENE: BoardScene = { elements: [], selectedIds: new Set(), grid: false, snap: false };
/** How far beside an object a click still chooses it, in pixels on screen. */
const CLICK_TOLERANCE_PX = 6;
const ADAPTIVE_RADIUS = 3; // Excalidraw's rounded corners that scale with the shape

/** The patch of an element that a Design panel change makes. */
function designPatch(change: DesignChange): Partial<ExcalidrawElement> {
  const patch: Record<string, unknown> = {};
  for (const key of ['x', 'y', 'width', 'height', 'opacity'] as const) if (change[key] !== undefined) patch[key] = change[key];
  if (change.rotation !== undefined) patch['angle'] = (((change.rotation % 360) + 360) % 360) * Math.PI / 180;
  if (change.rounded !== undefined) patch['roundness'] = change.rounded ? { type: ADAPTIVE_RADIUS } : null;
  return patch as Partial<ExcalidrawElement>;
}

/**
 * What the board's panels show (its elements, the selection, grid and snapping) kept current at most once a frame,
 * and the edits they make: each is an ordinary drawn change (undoable, saved as cells like any other).
 */
export function useBoardScene(excalidrawRef: RefObject<ExcalidrawImperativeAPI | null>) {
  const [scene, setScene] = useState<BoardScene>(EMPTY_SCENE);
  const keyRef = useRef('');
  const frameRef = useRef<number | null>(null);
  const latestRef = useRef<BoardScene>(EMPTY_SCENE);
  useEffect(() => () => { if (frameRef.current !== null) cancelAnimationFrame(frameRef.current); }, []);

  const track = useCallback((elements: readonly ExcalidrawElement[], appState: AppState) => {
    const selectedIds = Object.keys(appState.selectedElementIds).filter((id) => appState.selectedElementIds[id]);
    const key = `${getSceneVersion(elements)}|${selectedIds.join(',')}|${appState.gridModeEnabled}|${appState.objectsSnapModeEnabled}`;
    if (key === keyRef.current) return;
    keyRef.current = key;
    latestRef.current = { elements, selectedIds: new Set(selectedIds), grid: appState.gridModeEnabled, snap: appState.objectsSnapModeEnabled };
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      setScene(latestRef.current);
    });
  }, []);

  const edit = useCallback((elementId: string, patch: (element: ExcalidrawElement) => Partial<ExcalidrawElement>) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const elements = excalidraw.getSceneElementsIncludingDeleted()
      .map((element) => (element.id === elementId ? newElementWith(element, patch(element) as never) : element));
    excalidraw.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
  }, [excalidrawRef]);

  /** Aligns or spreads the selected objects, in one undoable step. */
  const arrange = useCallback((how: Arrangement) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const all = excalidraw.getSceneElementsIncludingDeleted();
    const { selectedElementIds } = excalidraw.getAppState();
    const selected = all.filter((element) => selectedElementIds[element.id] && !element.isDeleted && !element.locked);
    const shifts = withBelongings(arrangeShifts(selected, how), all);
    if (shifts.size === 0) return;
    const elements = all.map((element) => {
      const shift = shifts.get(element.id);
      return shift ? newElementWith(element, { x: element.x + shift.dx, y: element.y + shift.dy }) : element;
    });
    excalidraw.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
  }, [excalidrawRef]);

  const select = useCallback((elementId: string, add: boolean) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const current = excalidraw.getAppState().selectedElementIds;
    excalidraw.updateScene({ appState: { selectedElementIds: add ? { ...current, [elementId]: true } : { [elementId]: true } } });
    const element = excalidraw.getSceneElements().find((candidate) => candidate.id === elementId);
    if (element && !add) excalidraw.scrollToContent(element, { animate: true, fitToViewport: false });
  }, [excalidrawRef]);

  /** Chooses the object at a place on screen, or none: for a board to look at only, where Excalidraw itself chooses nothing. */
  const selectAt = useCallback((place: { clientX: number; clientY: number }) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const appState = excalidraw.getAppState();
    const element = elementAt(excalidraw.getSceneElements(), viewportCoordsToSceneCoords(place, appState), CLICK_TOLERANCE_PX / appState.zoom.value);
    excalidraw.updateScene({ appState: { selectedElementIds: element ? { [element.id]: true } : {} } });
  }, [excalidrawRef]);

  const rename = useCallback((elementId: string, name: string) => edit(elementId, (element) => (
    element.type === 'frame' || element.type === 'magicframe' ? { name: name.trim() || null } : { customData: { ...element.customData, name: name.trim() } }
  ) as Partial<ExcalidrawElement>), [edit]);

  const toggleLock = useCallback((elementId: string) => edit(elementId, (element) => ({ locked: !element.locked })), [edit]);

  const design = useCallback((elementId: string, change: DesignChange) => edit(elementId, () => designPatch(change)), [edit]);

  const setMode = useCallback((mode: 'gridModeEnabled' | 'objectsSnapModeEnabled') => {
    const excalidraw = excalidrawRef.current;
    if (excalidraw) excalidraw.updateScene({ appState: { [mode]: !excalidraw.getAppState()[mode] } as Pick<AppState, typeof mode> });
  }, [excalidrawRef]);

  /** Adds an element (given in part; the rest is filled in) at the middle of the view, selected; undoable. */
  const addAtCenter = useCallback((element: Record<string, unknown> & { width: number; height: number }) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const { scrollX, scrollY, zoom, width, height } = excalidraw.getAppState();
    const center = { x: width / 2 / zoom.value - scrollX, y: height / 2 / zoom.value - scrollY };
    const [added] = restoreElements([{ id: newId(), x: center.x - element.width / 2, y: center.y - element.height / 2, ...element } as unknown as ExcalidrawElement], null);
    excalidraw.updateScene({
      elements: [...excalidraw.getSceneElementsIncludingDeleted(), added],
      appState: { selectedElementIds: { [added.id]: true } },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    excalidraw.scrollToContent(added, { animate: true, fitToViewport: added.width > width / zoom.value || added.height > height / zoom.value });
  }, [excalidrawRef]);

  const addFrame = useCallback((preset: FramePreset) => addAtCenter({
    type: 'frame', width: preset.width, height: preset.height, name: preset.label.replace(/\s+\d.*$/, ''),
  }), [addAtCenter]);

  return {
    scene, track, select, selectAt, rename, toggleLock, design, arrange, addAtCenter, addFrame,
    toggleGrid: () => setMode('gridModeEnabled'),
    toggleSnap: () => setMode('objectsSnapModeEnabled'),
  };
}
