'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CaptureUpdateAction, Excalidraw, getCommonBounds, newElementWith, restoreElements } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { ExcalidrawElement, NonDeleted, ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { SyncClient, ServerEvent } from '../../services/syncClient';
import {
  addBoardItem, BOARD_COLUMN_FIELD, boardItemOfRow, changeBoardItem, changedFields, fetchBoard, placeBoardItem, removeBoardItem,
  restoreBoardItem,
  type BoardItem, type BoardItemFields,
} from '../../services/boards';
import { BORDER_ELEMENT_ID, borderRectangle, elementOfItem, embedAddress, fieldsOfElement, ownLinkTarget } from './boardElements';
import { newId } from '../../utils/ids';
import logger from '../../utils/logger';
import { toast } from 'sonner';
import { showProblem } from '../problemToast';
import BoardLayers from './BoardLayers';
import BoardDesign from './BoardDesign';
import BoardTools from './BoardTools';
import { useBoardScene } from './useBoardScene';
import { loadMissingPictures, storeNewPictures } from './boardImages';
import BoardComments from './BoardComments';
import { useObjectRemarks } from './useObjectRemarks';
import { useBoardPresence } from './useBoardPresence';
import { orderMoves, sortedLike } from './boardOrder';
import { PARENT_CHILD_FIELD } from '../../services/rowTree';
import { timeOfEdit } from '../../services/cellConflict';

/** How often drawn changes are saved while drawing or dragging (each save sends only the fields that changed). */
const SAVE_EVERY_MS = 250;
/** A press that moved no further than this is a click, not a move of the view. */
const CLICK_MOVE_PX = 5;
/** Other people's new items are read this long after the last sign of them (several come together). */
const NEW_ITEMS_READ_DELAY_MS = 400;

/** The element an item is drawn as (its look keeps the element's id; an item made elsewhere may not have one). */
function elementIdOf(item: Pick<BoardItem, 'id' | 'look'>): string {
  return typeof item.look['id'] === 'string' ? item.look['id'] : item.id;
}

/** Which side panels are open (Figma's Layers and Design): this device's choice; on a narrow screen, closed at first. */
type Panels = { layers: boolean; design: boolean };
const PANELS_KEY = 'structable.board.panels';

function initialPanels(): Panels {
  const wide = typeof window !== 'undefined' && window.innerWidth >= 1100;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(PANELS_KEY) ?? 'null');
    if (saved && typeof saved === 'object') return { layers: wide, design: wide, ...(saved as Partial<Panels>) };
  } catch (error) {
    logger.warn({ error: String(error) }, 'board: could not read which panels were open');
  }
  return { layers: wide, design: wide };
}

function savePanels(panels: Panels): void {
  try {
    window.localStorage.setItem(PANELS_KEY, JSON.stringify(panels));
  } catch (error) {
    logger.warn({ error: String(error) }, 'board: could not keep which panels are open');
  }
}

/** Figma's keys for its panels: Alt+1 Layers, Alt+8 Design (not while typing, where Option+digit types a character on a Mac). */
const PANEL_KEYS: Record<string, keyof Panels> = { Digit1: 'layers', Digit8: 'design' };

function usePanelKeys(toggle: (panel: keyof Panels) => void): void {
  const toggleRef = useRef(toggle);
  useEffect(() => { toggleRef.current = toggle; }, [toggle]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const panel = PANEL_KEYS[event.code];
      if (!panel || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      event.preventDefault();
      toggleRef.current(panel);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

type Props = {
  api: SyncClient;
  boardId: string;
  items: BoardItem[];
  dark: boolean;
  /** Where the board's design tools go (the header bar): the canvas's own corners stay Excalidraw's. */
  toolsSlot: HTMLElement | null;
  /** To look at only: nothing drawn here is saved, so nothing can be drawn. */
  isReadOnly: boolean;
  /** Who may comment on the board may comment on what is drawn on it, though they may not draw (docs/auth.md §2). */
  mayComment: boolean;
  /** Hands over what places things on the board from outside (the "Place a table" picker). */
  onReady: (place: (tableId: string, nodeId: string | null) => void) => void;
};

/**
 * The drawing of a board (Excalidraw), kept in step with its nodes: what is drawn here is saved as board items, one
 * changed cell at a time, and what others change arrives live (cells at once, new items in a moment).
 */
export default function BoardCanvas({ api, boardId, items, dark, toolsSlot, isReadOnly, mayComment, onReady }: Props) {
  const excalidrawRef = useRef<ExcalidrawImperativeAPI | null>(null);
  /** What each item is as last saved or received: a drawn change is saved only where it differs. */
  const knownRef = useRef(new Map<string, BoardItemFields>());
  /** Items taken off the board (here or elsewhere), as they last were: one drawn again (undo) is restored, not made anew. */
  const removedRef = useRef(new Map<string, { fields: BoardItemFields; elsewhere: boolean }>());
  /** Node id of each drawn element (an element made here gets a new node id). */
  const nodeOfElementRef = useRef(new Map<string, string>());
  /** The version of each element already looked at: unchanged elements are skipped. */
  const seenVersionRef = useRef(new Map<string, number>());
  /** The stacking order (node ids, bottom to top) as last sent or received: a change of it is sent as moves. */
  const orderRef = useRef<string[]>([]);
  /** Items first drawn from a copy (this device's): those the server's read lacks were removed elsewhere meanwhile. */
  const firstShownIdsRef = useRef<Set<string> | null>(null);
  /** Elements only drafted by others so far (not stored yet): never saved from here as new items. */
  const draftOnlyRef = useRef(new Set<string>());
  /** The version of each element last sent to the others as a draft. */
  const draftedVersionRef = useRef(new Map<string, number>());
  /** When each element was changed in the latest draft of it shown here (its drafter's clock). */
  const draftedAtRef = useRef(new Map<string, number>());
  /** Counts the nodes made for drawn objects, so what shows an object's node (its comments) updates once it has one. */
  const [, setNodesMade] = useState(0);
  const pendingRef = useRef<readonly ExcalidrawElement[] | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  const remember = useCallback((item: BoardItem, elementId: string) => {
    draftOnlyRef.current.delete(elementId);
    const { id, ...fields } = item;
    removedRef.current.delete(id);
    knownRef.current.set(id, fields);
    nodeOfElementRef.current.set(elementId, id);
  }, []);

  /** The border element around what is drawn now. */
  const withBorder = useCallback((elements: readonly ExcalidrawElement[]): ExcalidrawElement[] => {
    const drawn = elements.filter((element) => element.id !== BORDER_ELEMENT_ID && !element.isDeleted);
    const area = borderRectangle(drawn.length > 0 ? getCommonBounds(drawn) : null);
    const previous = elements.find((element) => element.id === BORDER_ELEMENT_ID);
    if (previous && previous.x === area.x && previous.y === area.y && previous.width === area.width && previous.height === area.height) {
      return [...elements];
    }
    const border = {
      ...(previous ?? {}), ...area, id: BORDER_ELEMENT_ID, type: 'rectangle', locked: true, strokeStyle: 'dashed', strokeWidth: 2,
      strokeColor: '#f9731680', backgroundColor: 'transparent', fillStyle: 'solid', roughness: 0, opacity: 100, roundness: { type: 3 },
      isDeleted: false, version: (previous?.version ?? 0) + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: Date.now(),
    } as unknown as ExcalidrawElement;
    seenVersionRef.current.set(BORDER_ELEMENT_ID, border.version);
    return previous ? elements.map((element) => (element.id === BORDER_ELEMENT_ID ? border : element)) : [border, ...elements];
  }, []);

  /**
   * What Excalidraw changed by itself while showing elements (it gives neighbours new stacking-order keys around one
   * that arrived) is no edit of this page's: it becomes the baseline. Saved, it would come back to every other page as
   * an edit, which their Excalidraw tidies again in its own way, and so on without end. An element with an edit made
   * here and not saved yet keeps that edit to save.
   */
  const acceptTidying = useCallback((shown: readonly ExcalidrawElement[], versionsGiven: Map<string, number>) => {
    for (const element of shown) {
      const given = versionsGiven.get(element.id);
      if (given === undefined || given === element.version || seenVersionRef.current.get(element.id) !== given) continue;
      seenVersionRef.current.set(element.id, element.version);
      const nodeId = nodeOfElementRef.current.get(element.id);
      if (nodeId && knownRef.current.has(nodeId) && !element.isDeleted) knownRef.current.set(nodeId, fieldsOfElement(element, origin));
    }
  }, [origin]);

  /** Shows elements given from outside (others' changes, the border) without making them an undo step or a save. */
  const showElements = useCallback((elements: readonly ExcalidrawElement[]) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const given = withBorder(elements);
    // Only what came from outside is restored (made whole): the scene's own elements stay the very objects Excalidraw
    // works on. A shape being drawn this moment is changed in place as the pointer moves, so a copy of it would stop
    // growing; and restore leaves out "invisibly small" elements, which a shape just begun is.
    const inScene = new Set<ExcalidrawElement>(excalidraw.getSceneElementsIncludingDeleted());
    const restoredById = new Map(restoreElements(given, null, { repairBindings: true }).map((element) => [element.id, element]));
    const restored = given.map((element) => (inScene.has(element) ? element : restoredById.get(element.id) ?? element));
    for (const element of restored) if (element.id !== BORDER_ELEMENT_ID && !seenVersionRef.current.has(element.id)) seenVersionRef.current.set(element.id, element.version);
    const versionsGiven = new Map(restored.map((element) => [element.id, element.version]));
    excalidraw.updateScene({ elements: restored, captureUpdate: CaptureUpdateAction.NEVER });
    acceptTidying(excalidraw.getSceneElementsIncludingDeleted(), versionsGiven);
    loadMissingPictures(excalidraw, restored);
  }, [withBorder, acceptTidying]);

  /** A picture just added is stored as a file first, so its item is saved with it; true when that happened now. */
  const storePictures = useCallback((elements: readonly ExcalidrawElement[], files: BinaryFiles): boolean => {
    const excalidraw = excalidrawRef.current;
    const patches = excalidraw ? storeNewPictures(elements, files) : new Map();
    if (!excalidraw || patches.size === 0) return false;
    queueMicrotask(() => excalidraw.updateScene({
      elements: excalidraw.getSceneElementsIncludingDeleted().map((element) => {
        const patch = patches.get(element.id);
        return patch ? newElementWith(element, patch as never) : element;
      }),
      captureUpdate: CaptureUpdateAction.EVENTUALLY,
    }));
    return true;
  }, []);

  /** One item as others changed it: drawn as they have it (and known, so it is not saved back). */
  const applyItem = useCallback((item: BoardItem) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const scene = excalidraw.getSceneElementsIncludingDeleted();
    const elementId = elementIdOf(item);
    const previous = scene.find((element) => element.id === elementId);
    const next = elementOfItem(item, previous) as ExcalidrawElement;
    remember(item, elementId);
    seenVersionRef.current.set(elementId, next.version);
    showElements(previous ? scene.map((element) => (element.id === elementId ? next : element)) : [...scene, next]);
    // What is drawn is the baseline, not what was received: Excalidraw tidies an element as it draws it (its place
    // in the stacking order, empty lists), and that is no edit of this page's to save back.
    const shown = excalidraw.getSceneElementsIncludingDeleted().find((element) => element.id === elementId);
    if (shown) {
      knownRef.current.set(item.id, fieldsOfElement(shown, origin));
      seenVersionRef.current.set(elementId, shown.version);
    }
  }, [origin, remember, showElements]);

  /** Others' drafts, drawn at once; they are theirs to store, so what they show is this page's baseline. */
  const applyDrafts = useCallback((drafts: ExcalidrawElement[]) => {
    const excalidraw = excalidrawRef.current;
    if (!excalidraw) return;
    const scene = excalidraw.getSceneElementsIncludingDeleted();
    const byId = new Map(scene.map((element) => [element.id, element]));
    const newer = drafts.filter((draft) => typeof draft?.id === 'string' && draft.id !== BORDER_ELEMENT_ID && (byId.get(draft.id)?.version ?? -1) < draft.version);
    if (newer.length === 0) return;
    const replaced = new Map(newer.map((draft) => [draft.id, draft]));
    for (const draft of newer) {
      if (!nodeOfElementRef.current.has(draft.id)) draftOnlyRef.current.add(draft.id);
      if (typeof draft.updated === 'number') draftedAtRef.current.set(draft.id, draft.updated);
    }
    showElements([...scene.map((element) => replaced.get(element.id) ?? element), ...newer.filter((draft) => !byId.has(draft.id))]);
    for (const shown of excalidraw.getSceneElementsIncludingDeleted()) {
      if (!replaced.has(shown.id)) continue;
      seenVersionRef.current.set(shown.id, shown.version);
      draftedVersionRef.current.set(shown.id, shown.version);
      const nodeId = nodeOfElementRef.current.get(shown.id);
      if (nodeId && knownRef.current.has(nodeId) && !shown.isDeleted) knownRef.current.set(nodeId, fieldsOfElement(shown, origin));
    }
  }, [origin, showElements]);

  /**
   * Whether what was stored of an element at `storedAt` (ms) is older than the draft of it shown here: someone moving
   * an object is seen moving at once (drafts), while what they stored on the way arrives seconds later; shown, it
   * would pull the object back along its path. Their last stored value is made after their last draft, so it shows.
   */
  const olderThanDraft = useCallback((elementId: string, storedAt: number | undefined): boolean => {
    const draftedAt = draftedAtRef.current.get(elementId);
    return draftedAt !== undefined && storedAt !== undefined && storedAt < draftedAt;
  }, []);

  /** A new item read from the server: drawn as stored, unless a newer draft of it shows (then only known). */
  const applyNewItem = useCallback((item: BoardItem, storedAt: number | undefined) => {
    const elementId = elementIdOf(item);
    if (!olderThanDraft(elementId, storedAt)) {
      applyItem(item);
      return;
    }
    remember(item, elementId);
    logger.info({ boardId, nodeId: item.id }, 'board: an item read while someone moves it; their draft stays shown');
  }, [applyItem, boardId, olderThanDraft, remember]);

  const removeItem = useCallback((nodeId: string) => {
    const excalidraw = excalidrawRef.current;
    const known = knownRef.current.get(nodeId);
    if (!excalidraw || !known) return;
    knownRef.current.delete(nodeId);
    removedRef.current.set(nodeId, { fields: known, elsewhere: true });
    const scene = excalidraw.getSceneElementsIncludingDeleted();
    const elementId = [...nodeOfElementRef.current].find(([, id]) => id === nodeId)?.[0];
    showElements(scene.map((element) => {
      if (element.id !== elementId) return element;
      const deleted = { ...element, isDeleted: true, version: element.version + 1 } as ExcalidrawElement;
      seenVersionRef.current.set(element.id, deleted.version);
      return deleted;
    }));
  }, [showElements]);

  /** An item drawn again after its removal (undo, or still being edited when someone removed it): restored with its edits. */
  const restore = useCallback((nodeId: string, removed: { fields: BoardItemFields; elsewhere: boolean }, fields: BoardItemFields,
    failed: (what: string) => (error: unknown) => void) => {
    removedRef.current.delete(nodeId);
    knownRef.current.set(nodeId, fields);
    restoreBoardItem(api, nodeId).catch(failed('a restored item'));
    const changes = changedFields(removed.fields, fields);
    if (Object.keys(changes).length > 0) changeBoardItem(api, nodeId, changes).catch(failed('a change'));
    if (removed.elsewhere) toast.info(`Brought back “${fields.name || 'an object'}”: it was removed elsewhere while you were changing it`);
    logger.info({ boardId, nodeId, elsewhere: removed.elsewhere, changed: Object.keys(changes) }, 'board: removed item drawn again, restored');
  }, [api, boardId]);

  /** Node ids of the drawn items, bottom to top (the order the board's list of children should have). */
  const nodeOrder = useCallback((elements: readonly ExcalidrawElement[]): string[] => elements.flatMap((element) => {
    if (element.isDeleted || element.id === BORDER_ELEMENT_ID) return [];
    const nodeId = nodeOfElementRef.current.get(element.id);
    return nodeId && knownRef.current.has(nodeId) ? [nodeId] : [];
  }), []);

  /** The node drawn right below `element` (a new item goes right after it in the list); '' when none is. */
  const nodeBelow = useCallback((elements: readonly ExcalidrawElement[], element: ExcalidrawElement): string =>
    nodeOrder(elements.slice(0, elements.indexOf(element))).at(-1) ?? '', [nodeOrder]);

  /** A changed stacking order (brought to front, sent back…), sent as the fewest moves in the board's list. */
  const sendOrder = useCallback((elements: readonly ExcalidrawElement[], failed: (what: string) => (error: unknown) => void) => {
    const order = nodeOrder(elements);
    const moves = orderMoves(orderRef.current, order);
    orderRef.current = order;
    for (const move of moves) placeBoardItem(api, boardId, move.itemId, move.afterId, move.beforeId).catch(failed('a new stacking order'));
    if (moves.length > 0) logger.info({ boardId, moves: moves.length }, 'board: stacking order changed here, sent');
  }, [api, boardId, nodeOrder]);

  /** The board's list as it is now (changed elsewhere): what is drawn is stacked in its order. */
  const followOrder = useCallback((itemIds: readonly string[]) => {
    const excalidraw = excalidrawRef.current;
    // A change drawn here and not saved yet is sent first (its order too); the list follows from the server after it.
    if (!excalidraw || pendingRef.current) return;
    const sorted = sortedLike(excalidraw.getSceneElementsIncludingDeleted(), (element) => nodeOfElementRef.current.get(element.id), itemIds);
    if (sorted) showElements(sorted);
    orderRef.current = nodeOrder(excalidraw.getSceneElementsIncludingDeleted());
  }, [nodeOrder, showElements]);

  /** Saves what was drawn since the last save: new items, changed fields, removed items. */
  const save = useCallback((elements: readonly ExcalidrawElement[]) => {
    const failed = (what: string) => (error: unknown) => {
      logger.error({ error: String(error), boardId }, `board: could not queue ${what}`);
      showProblem(`Could not save ${what} on the board`, error);
    };
    for (const element of elements) {
      if (element.id === BORDER_ELEMENT_ID || seenVersionRef.current.get(element.id) === element.version) continue;
      if (draftOnlyRef.current.has(element.id)) continue;
      seenVersionRef.current.set(element.id, element.version);
      const nodeId = nodeOfElementRef.current.get(element.id);
      const known = nodeId ? knownRef.current.get(nodeId) : undefined;
      if (element.isDeleted) {
        if (nodeId && known) {
          knownRef.current.delete(nodeId);
          removedRef.current.set(nodeId, { fields: known, elsewhere: false });
          removeBoardItem(api, nodeId).catch(failed('a removal'));
        }
        continue;
      }
      const fields = fieldsOfElement(element, origin);
      const removed = nodeId ? removedRef.current.get(nodeId) : undefined;
      if (nodeId && removed) {
        restore(nodeId, removed, fields, failed);
        continue;
      }
      if (!nodeId || !known) {
        const id = nodeId ?? newId();
        remember({ id, ...fields }, element.id);
        addBoardItem(api, boardId, { id, ...fields }, nodeBelow(elements, element)).catch(failed('a new item'));
        if (!nodeId) setNodesMade((count) => count + 1);
        continue;
      }
      const changes = changedFields(known, fields);
      if (Object.keys(changes).length === 0) continue;
      knownRef.current.set(nodeId, fields);
      changeBoardItem(api, nodeId, changes).catch(failed('a change'));
    }
    sendOrder(elements, failed);
    const excalidraw = excalidrawRef.current;
    const border = elements.find((element) => element.id === BORDER_ELEMENT_ID);
    const area = borderRectangle(getCommonBounds(elements.filter((element) => element.id !== BORDER_ELEMENT_ID && !element.isDeleted)));
    if (excalidraw && (!border || border.x !== area.x || border.y !== area.y || border.width !== area.width || border.height !== area.height)) {
      showElements(excalidraw.getSceneElementsIncludingDeleted());
    }
  }, [api, boardId, origin, nodeBelow, remember, restore, sendOrder, showElements]);

  const boardScene = useBoardScene(excalidrawRef);
  const { track } = boardScene;
  const [panels, setPanels] = useState(initialPanels);
  const togglePanel = (panel: keyof Panels) => setPanels((current) => {
    const next = { ...current, [panel]: !current[panel] };
    savePanels(next);
    return next;
  });

  usePanelKeys(togglePanel);
  const presence = useBoardPresence(api, boardId, excalidrawRef, applyDrafts);
  const { drafted } = presence;
  const { selectionChanged } = presence;
  useEffect(() => selectionChanged(boardScene.scene.selectedIds), [boardScene.scene.selectedIds, selectionChanged]);
  const { remarksByNode, addComment } = useObjectRemarks(api);
  const remarksOfElement = (elementId: string) => {
    const nodeId = nodeOfElementRef.current.get(elementId);
    return (nodeId && remarksByNode.get(nodeId)) || [];
  };

  const handleChange = useCallback((elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    track(elements, appState);
    if (isReadOnly || storePictures(elements, files)) return;
    const changedHere = elements.filter((element) => element.id !== BORDER_ELEMENT_ID
      && seenVersionRef.current.get(element.id) !== element.version
      && draftedVersionRef.current.get(element.id) !== element.version
      && !draftOnlyRef.current.has(element.id));
    if (changedHere.length > 0) {
      for (const element of changedHere) draftedVersionRef.current.set(element.id, element.version);
      drafted(changedHere);
    }
    pendingRef.current = elements;
    if (saveTimerRef.current) return;
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const latest = pendingRef.current;
      pendingRef.current = null;
      if (latest) save(latest);
    }, SAVE_EVERY_MS);
  }, [drafted, isReadOnly, save, storePictures, track]);

  // Saved before leaving: a change drawn in the last moment is not lost.
  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (pendingRef.current) save(pendingRef.current);
  }, [save]);

  // Others' changes, live: a changed cell of a known item at once; new items once read.
  useEffect(() => {
    let readTimer: ReturnType<typeof setTimeout> | null = null;
    const readNewItems = () => {
      readTimer = null;
      const started = performance.now();
      fetchBoard(api, boardId)
        .then(({ items: current, storedAt }) => {
          const fresh = current.filter((item) => !knownRef.current.has(item.id));
          for (const item of fresh) applyNewItem(item, storedAt.get(item.id));
          followOrder(current.map((item) => item.id));
          if (fresh.length > 0) logger.info({ boardId, items: fresh.length, ms: Math.round(performance.now() - started) }, 'board: others’ new items shown');
        })
        .catch((error: unknown) => logger.warn({ error: String(error), boardId }, 'board: could not read new items; they show on the next change'));
    };
    const readSoon = () => {
      if (readTimer) clearTimeout(readTimer);
      readTimer = setTimeout(readNewItems, NEW_ITEMS_READ_DELAY_MS);
    };
    const subscription = api.events$.subscribe((event: ServerEvent) => {
      if ('cell_value' in event) {
        const { row_id: rowId, col_id: columnId, value, hlc } = event.cell_value;
        const field = BOARD_COLUMN_FIELD.get(columnId);
        const known = knownRef.current.get(rowId);
        if (!field || !known || olderThanDraft(elementIdOf({ id: rowId, ...known }), hlc ? timeOfEdit(hlc)?.getTime() : undefined)) return;
        const next = { ...known, [field]: boardItemOfRow({ id: rowId, [columnId]: value })[field] };
        if (Object.keys(changedFields(known, next)).length > 0) applyItem({ id: rowId, ...next });
      } else if ('row_deleted' in event) {
        removeItem(event.row_deleted.row_id);
      } else if ('many_to_many' in event && event.many_to_many.data.row_id === boardId) {
        if (event.many_to_many.data.field_id === PARENT_CHILD_FIELD) followOrder(event.many_to_many.data.item_ids);
        readSoon();
      } else if ('row_created' in event) {
        readSoon();
      }
    });
    return () => {
      subscription.unsubscribe();
      if (readTimer) clearTimeout(readTimer);
    };
  }, [api, boardId, applyItem, applyNewItem, followOrder, olderThanDraft, removeItem]);

  // An object the server says is deleted (removed elsewhere, while this page drew it from its own copy) is taken off
  // here too: otherwise each move around it sends another change the server refuses. Undo brings it back (restored).
  useEffect(() => {
    const subscription = api.rejected$.subscribe((refused) => {
      for (const change of refused) {
        const rowId = change.data['row_id'];
        if (typeof rowId !== 'string' || !knownRef.current.has(rowId) || !/was deleted/.test(change.reason)) continue;
        logger.info({ boardId, nodeId: rowId }, 'board: an object deleted on the server is taken off here too');
        removeItem(rowId);
      }
    });
    return () => subscription.unsubscribe();
  }, [api, boardId, removeItem]);

  const initialElements = useCallback(() => {
    const elements = items.map((item) => {
      const element = elementOfItem(item) as ExcalidrawElement;
      remember(item, element.id);
      seenVersionRef.current.set(element.id, element.version);
      return element;
    });
    orderRef.current = items.map((item) => item.id);
    firstShownIdsRef.current = new Set(items.map((item) => item.id));
    const restored = restoreElements(withBorder(elements), null, { repairBindings: true });
    // What is drawn is the baseline (as for others' changes): Excalidraw makes each look whole as it draws it (empty
    // lists, defaults), and that is no edit to save; saved, an untouched board would show changes pending on opening.
    for (const element of restored) {
      const nodeId = nodeOfElementRef.current.get(element.id);
      if (nodeId && knownRef.current.has(nodeId)) knownRef.current.set(nodeId, fieldsOfElement(element, origin));
    }
    return restored;
  }, [items, origin, remember, withBorder]);

  // The first items read after the copy drawn at first (the server's, with this device's unsent changes): what that copy
  // had and they lack was removed elsewhere, so it goes here too (else each change around it would be refused).
  const takeOffRemovedMeanwhile = useCallback((current: BoardItem[]) => {
    const firstShown = firstShownIdsRef.current;
    if (!firstShown) return;
    firstShownIdsRef.current = null;
    const present = new Set(current.map((item) => item.id));
    const removed = [...firstShown].filter((id) => !present.has(id) && knownRef.current.has(id));
    removed.forEach(removeItem);
    if (removed.length > 0) logger.info({ boardId, removed }, 'board: objects removed elsewhere since this device’s copy taken off');
  }, [boardId, removeItem]);

  // Items read later (the server's copy after this device's): those not drawn yet are added; drawn ones stay as they are.
  useEffect(() => {
    if (!excalidrawRef.current) return;
    items.filter((item) => !knownRef.current.has(item.id)).forEach(applyItem);
    takeOffRemovedMeanwhile(items);
  }, [items, applyItem, takeOffRemovedMeanwhile]);

  const { addAtCenter } = boardScene;
  const place = useCallback((tableId: string, nodeId: string | null) => addAtCenter({
    type: 'embeddable', ...(nodeId ? { width: 480, height: 320 } : { width: 720, height: 480 }),
    link: embedAddress(tableId, nodeId), strokeColor: '#0ea5e9', backgroundColor: 'transparent', roundness: { type: 3 },
  }), [addAtCenter]);

  const renderEmbeddable = useCallback((element: NonDeleted<ExcalidrawEmbeddableElement>) => {
    const target = ownLinkTarget(element.link, origin);
    if (!target) return null;
    return <iframe className="board-embed" src={embedAddress(target.tableId, target.nodeId)} title={target.nodeId ? 'A node of a table' : 'A table'} />;
  }, [origin]);

  /** Where the pointer went down on a board to look at only: up at the same place is a click, elsewhere it moved the view. */
  const pressedAtRef = useRef<{ x: number; y: number } | null>(null);
  const picksByClick = isReadOnly && mayComment;
  const handlePress = (event: React.PointerEvent) => { pressedAtRef.current = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null; };
  /** Not when the pointer goes up: Excalidraw handles that after us, and chooses nothing. */
  const handleClick = (event: React.MouseEvent) => {
    const pressedAt = pressedAtRef.current;
    pressedAtRef.current = null;
    if (!pressedAt || Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) > CLICK_MOVE_PX) return;
    if ((event.target as Element).tagName === 'CANVAS') boardScene.selectAt(event);
  };

  const { scene } = boardScene;
  const selected = scene.elements.filter((element) => scene.selectedIds.has(element.id) && !element.isDeleted);
  return (
    <div className="board-workspace">
      {panels.layers && !isReadOnly && (
        <BoardLayers elements={scene.elements} selectedIds={scene.selectedIds} onSelect={boardScene.select} onRename={boardScene.rename} onToggleLock={boardScene.toggleLock} remarkCount={(elementId) => remarksOfElement(elementId).length} />
      )}
      <div className="board-excalidraw" onPointerDownCapture={picksByClick ? handlePress : undefined} onClick={picksByClick ? handleClick : undefined}>
    <Excalidraw
      excalidrawAPI={(excalidraw) => {
        excalidrawRef.current = excalidraw;
        onReady(place);
      }}
      initialData={() => ({ elements: initialElements(), scrollToContent: true })}
      onChange={handleChange}
      // Keys go to the board at once (R for a rectangle…), on its page and in a drawing opened from a cell.
      autoFocus
      isCollaborating
      viewModeEnabled={isReadOnly}
      onPointerUpdate={({ pointer }) => presence.pointerMoved(pointer.x, pointer.y)}
      theme={dark ? 'dark' : 'light'}
      validateEmbeddable={(link) => (ownLinkTarget(link, origin) ? true : undefined)}
      renderEmbeddable={renderEmbeddable}
    />
      </div>
      {toolsSlot && !isReadOnly && createPortal(
        <BoardTools
          layersOpen={panels.layers}
          designOpen={panels.design}
          grid={scene.grid}
          snap={scene.snap}
          onToggleLayers={() => togglePanel('layers')}
          onToggleDesign={() => togglePanel('design')}
          onToggleGrid={boardScene.toggleGrid}
          onToggleSnap={boardScene.toggleSnap}
          onAddFrame={boardScene.addFrame}
        />,
        toolsSlot,
      )}
      {panels.design && !isReadOnly && (
        <BoardDesign selected={selected} onChange={boardScene.design} onArrange={boardScene.arrange}>
          {selected.length === 1 && (
            <BoardComments nodeId={nodeOfElementRef.current.get(selected[0].id)} remarks={remarksOfElement(selected[0].id)} onComment={addComment} />
          )}
        </BoardDesign>
      )}
      {/* Comments are not part of designing: who may comment but not draw gets them on their own. */}
      {picksByClick && (
        <aside className="board-panel board-comments-panel" aria-label="Comments on the board">
          {selected.length === 1
            ? <BoardComments nodeId={nodeOfElementRef.current.get(selected[0].id)} remarks={remarksOfElement(selected[0].id)} onComment={addComment} />
            : <p className="board-panel-empty">Click something on the board to read its comments or add one.</p>}
        </aside>
      )}
    </div>
  );
}
