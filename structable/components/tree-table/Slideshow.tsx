'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import {
  ChevronLeft, ChevronRight, Expand, Focus, ImageIcon, List, Pause, Pencil, Play, RefreshCw, Route, Shrink, Shuffle, Type, X,
} from 'lucide-react';
import type { DataRow } from '../../types/table';
import { useBehaviorSubject } from '../../hooks/useBehaviorSubject';
import { useNodeTouch } from '../../hooks/useNodeTouch';
import { DEFAULT_SETTINGS, motionAllowed, settings$, updateSetting } from '../../services/settings';
import { pictureSizeFor, slidePictureUrl } from '../../services/slidePictures';
import { editorValue } from '../../utils/richText';
import logger from '../../utils/logger';
import CellEditor from '../CellEditor';
import ValueNote from '../ValueNote';
import { valueNoteOf } from '../../services/valueNote';
import type { Column } from './columns';
import { rowTitle } from './search';
import type { ClassBadge } from './classBadges';
import RowAncestorPath from './RowAncestorPath';
import {
  SLIDE_SECONDS, currentIndex, nameOnlyToggled, showsNameOnly, slideActionOf, slideOrder, steppedIndex, swipeAction,
  type Slide, type SlideAction, type SlideshowPrefs,
} from './slideshowModel';

export type { Slide };

/** Saving an edited text: not ok (e.g. not a number) keeps the editor open; ok gives the value now stored. */
export type SlideSave = { ok: false } | { ok: true; stored: unknown };

type Props = {
  tableId: string;
  /** The nodes to show, in the table's order (the shown rows, or the selected ones). */
  slides: Slide[];
  /** The node to start at (the cursor's); the first when unset. */
  startId: string | null;
  /** The name column, then the other columns shown in the table (their cells under the name: "details"). */
  nameColumn: Column;
  fields: Column[];
  renderValue: (row: DataRow, column: Column) => ReactNode;
  /** A node's class icons (in the breadcrumb). */
  badgesOf: (row: DataRow) => ClassBadge[];
  hasValue: (row: DataRow, column: Column) => boolean;
  /** Whether a cell is edited as text here (names, texts, numbers, dates; not files, links or yes/no). */
  editsAsText: (rowId: string, column: Column) => boolean;
  editTextOf: (row: DataRow, column: Column) => string;
  /** `startText`: what the editor started with; `stored`: the value then (the base of the edit). */
  saveText: (rowId: string, column: Column, text: string, startText: string, stored: unknown) => SlideSave;
  /** Now showing this node (the page's address follows it). */
  onShow: (rowId: string) => void;
  /** Closed, at the node shown last (the table puts its cursor there). */
  onClose: (rowId: string | null) => void;
};

type Editing = { rowId: string; column: Column; startText: string; stored: unknown };

const updatePrefs = (change: Partial<SlideshowPrefs>) => updateSetting('slideshow', { ...settings$.value.slideshow, ...change });

/**
 * A table's nodes one at a time, big: to read through them (affirmations, flash cards, a list to review), by hand
 * (keys, swipes, buttons) or playing on by itself; the shown node's cells can be edited in place.
 */
export default function Slideshow(props: Props) {
  const { slides, startId, onClose } = props;
  const prefs = useBehaviorSubject(settings$, DEFAULT_SETTINGS).slideshow;
  const [seed, setSeed] = useState<number | null>(() => (prefs.shuffle ? Date.now() : null));
  const order = useMemo(() => slideOrder(slides.map((slide) => slide.rowId), seed), [slides, seed]);
  const slideById = useMemo(() => new Map(slides.map((slide) => [slide.rowId, slide])), [slides]);
  const [currentId, setCurrentId] = useState<string | null>(startId ?? order[0] ?? null);
  const lastIndexRef = useRef(0);
  const index = currentIndex(order, currentId, lastIndexRef.current);
  lastIndexRef.current = index;
  const slide = slideById.get(order[index] ?? '');
  useNodeTouch(props.tableId, slide?.rowId); // a slide shown is a node opened (When Last Touched)
  const [playing, setPlaying] = useState(false);
  const [editing, setEditingState] = useState<Editing | null>(null);
  // The edit open now, at once (a blur and a click can both save in one moment: only the first does).
  const editingRef = useRef<Editing | null>(null);
  const setEditing = (next: Editing | null) => { editingRef.current = next; setEditingState(next); };
  const [pictureVariant, setPictureVariant] = useState(0);
  // Focus: only the slide, no controls; Esc or a tap brings them back (the keys and swipes still work).
  const [focus, setFocus] = useState(false);
  const fullScreen = useFullScreen();
  const overlayRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);

  const startEditing = (column: Column) => {
    if (!slide || !props.editsAsText(slide.rowId, column)) return;
    setPlaying(false);
    setEditing({ rowId: slide.rowId, column, startText: props.editTextOf(slide.row, column), stored: slide.row[column.id] ?? null });
  };
  const stopEditing = () => {
    setEditing(null);
    overlayRef.current?.focus({ preventScroll: true });
  };
  /** Saves what is typed; true when saved (or nothing changed, or nothing edited). */
  const saveEdit = (stay: boolean): boolean => {
    const edit = editingRef.current;
    if (!edit || !editorRef.current) return true;
    const text = editorValue(editorRef.current);
    const saved = props.saveText(edit.rowId, edit.column, text, edit.startText, edit.stored);
    if (!saved.ok) return false;
    if (stay) setEditing({ ...edit, startText: text, stored: saved.stored });
    else stopEditing();
    return true;
  };

  /** Another slide; an edit open is saved first (not moving while it can't be: the text stays). */
  const goTo = (nextIndex: number) => {
    if (!saveEdit(false)) return;
    setCurrentId(order[nextIndex] ?? null);
    setPictureVariant(0);
  };
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  const close = () => {
    if (!saveEdit(false)) return;
    fullScreen.leave();
    onClose(slide?.rowId ?? null);
  };

  /** Focus mode on or off, the keys staying with the slideshow (the control pressed may be gone with the controls). */
  const showFocus = (on: boolean) => {
    setFocus(on);
    overlayRef.current?.focus({ preventScroll: true });
  };

  const run = (action: SlideAction) => {
    const actions: Record<SlideAction, () => void> = {
      next: () => goTo(steppedIndex(index, 1, order.length)),
      previous: () => goTo(steppedIndex(index, -1, order.length)),
      first: () => goTo(0),
      last: () => goTo(order.length - 1),
      edit: () => startEditing(props.nameColumn),
      close: () => (focus ? showFocus(false) : close()),
      focus: () => showFocus(!focus),
      play: () => setPlaying((was) => !was),
      shuffle: () => {
        setSeed(prefs.shuffle ? null : Date.now());
        updatePrefs({ shuffle: !prefs.shuffle });
      },
      details: () => updatePrefs({ details: !prefs.details }),
      path: () => updatePrefs({ path: !prefs.path }),
      nameOnly: () => updatePrefs(nameOnlyToggled(prefs)),
      fullScreen: fullScreen.toggle,
      pictures: () => {
        if (!prefs.pictures) toast.info('Pictures are made by Pollinations.ai from each node’s name (its words are sent there).');
        updatePrefs({ pictures: !prefs.pictures });
      },
    };
    actions[action]();
  };

  // Playing: the next slide after the chosen time (not while editing, nor with one slide).
  useEffect(() => {
    if (!playing || editing || prefs.seconds <= 0 || order.length < 2) return;
    const timer = window.setTimeout(() => goToRef.current(steppedIndex(index, 1, order.length)), prefs.seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [playing, editing, prefs.seconds, index, order.length]);

  useEffect(() => {
    overlayRef.current?.focus({ preventScroll: true });
    logger.info({ slides: slides.length }, 'slideshow opened');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const shownId = slide?.rowId;
  const onShowRef = useRef(props.onShow);
  onShowRef.current = props.onShow;
  useEffect(() => { if (shownId) onShowRef.current(shownId); }, [shownId]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    // The table under it must not act on the keys (they reach it through the portal).
    event.stopPropagation();
    if (editing) return;
    const action = slideActionOf(event);
    if (!action) return;
    event.preventDefault();
    run(action);
  };

  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const onTouchEnd = (event: React.TouchEvent) => {
    const start = touchStart.current;
    const touch = event.changedTouches[0];
    touchStart.current = null;
    if (!start || !touch || editing) return;
    const action = swipeAction(touch.clientX - start.x, touch.clientY - start.y);
    if (action) run(action);
  };

  return createPortal(
    <div
      ref={overlayRef}
      className="slideshow"
      data-focus={focus}
      role="dialog"
      aria-modal="true"
      aria-label="Slideshow"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onTouchStart={(event) => { const touch = event.touches[0]; touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null; }}
      onTouchEnd={onTouchEnd}
      onClick={focus ? () => showFocus(false) : undefined}
    >
      {prefs.pictures && slide && <SlidePicture text={rowTitle(slide.row)} rowId={slide.rowId} variant={pictureVariant} />}
      {focus ? (
        <p className="slideshow-focus-hint" aria-live="polite">Esc or a tap shows the controls</p>
      ) : (
        <>
          <button type="button" className="slideshow-close" title="Close (Esc)" aria-label="Close the slideshow" onClick={close}>
            <X size={20} aria-hidden />
          </button>
          <button type="button" className="slideshow-side slideshow-side-previous" aria-label="Previous (←)" title="Previous (←)" onClick={() => run('previous')} disabled={order.length < 2}>
            <ChevronLeft size={32} aria-hidden />
          </button>
        </>
      )}
      <main className="slideshow-stage">
        {slide ? (
          <SlideContent
            key={slide.rowId}
            slide={slide}
            props={props}
            details={prefs.details}
            path={prefs.path}
            onNavigate={close}
            editing={editing?.rowId === slide.rowId ? editing : null}
            editorRef={editorRef}
            onEdit={startEditing}
            onCommit={() => saveEdit(false)}
            onSave={() => saveEdit(true)}
            onCancel={stopEditing}
          />
        ) : (
          <p className="slideshow-empty">No nodes to show.</p>
        )}
      </main>
      {!focus && (
        <>
          <button type="button" className="slideshow-side slideshow-side-next" aria-label="Next (→)" title="Next (→, Space)" onClick={() => run('next')} disabled={order.length < 2}>
            <ChevronRight size={32} aria-hidden />
          </button>
          <SlideshowControls
            position={order.length > 0 ? index + 1 : 0}
            count={order.length}
            playing={playing}
            prefs={prefs}
            fullScreen={fullScreen.active}
            canEdit={Boolean(slide && props.editsAsText(slide.rowId, props.nameColumn)) && !editing}
            onAction={run}
            onAnotherPicture={() => setPictureVariant((variant) => variant + 1)}
          />
        </>
      )}
      {!focus && playing && !editing && prefs.seconds > 0 && order.length > 1 && (
        <div key={`${index}:${prefs.seconds}`} className="slideshow-progress" style={{ animationDuration: `${prefs.seconds}s` }} aria-hidden />
      )}
    </div>,
    document.body,
  );
}

/**
 * The shown node: (path) where it is, its ancestors up to its parent as links (following one closes the show),
 * its name, big, and (details) its other cells; each editable here.
 */
function SlideContent({ slide, props, details, path, onNavigate, editing, editorRef, onEdit, onCommit, onSave, onCancel }: {
  slide: Slide;
  props: Props;
  details: boolean;
  path: boolean;
  onNavigate: () => void;
  editing: Editing | null;
  editorRef: React.MutableRefObject<HTMLDivElement | null>;
  onEdit: (column: Column) => void;
  onCommit: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { row, rowId, ancestors } = slide;
  const fields = details
    ? props.fields.filter((column) => props.hasValue(row, column) || valueNoteOf(row, column.id) || editing?.column.id === column.id)
    : [];
  const cell = (column: Column, className: string) => (editing?.column.id === column.id ? (
    <CellEditor
      value={editing.startText}
      savedText={editing.startText}
      className={`slideshow-editor ${className}`}
      aria-label={`Edit ${column.label}`}
      elementRef={(element) => { editorRef.current = element; }}
      onCommit={onCommit}
      onBlur={onCommit}
      onSave={onSave}
      onCancel={onCancel}
    />
  ) : (
    <div
      className={`${className}${props.editsAsText(rowId, column) ? ' slideshow-editable' : ''}`}
      title={props.editsAsText(rowId, column) ? 'Double-click to edit' : undefined}
      onDoubleClick={() => onEdit(column)}
    >
      {props.renderValue(row, column)}
    </div>
  ));
  return (
    <div className={`slideshow-slide${motionAllowed() ? ' slideshow-slide-enter' : ''}`}>
      {path && ancestors.length > 0 && (
        <RowAncestorPath
          tableId={props.tableId}
          path={ancestors}
          badgesOf={props.badgesOf}
          maxShown={ancestors.length}
          className="slideshow-path"
          onNavigate={onNavigate}
        />
      )}
      {cell(props.nameColumn, 'slideshow-name')}
      {fields.length > 0 && (
        <dl className="slideshow-fields">
          {fields.map((column) => (
            <div key={column.id} className="slideshow-field">
              <dt>{column.label}</dt>
              <dd>{cell(column, 'slideshow-field-value')}<ValueNote note={valueNoteOf(row, column.id)} /></dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** The picture behind a slide, faded in once loaded (they take a few seconds to make); a failure is only noted. */
function SlidePicture({ text, rowId, variant }: { text: string; rowId: string; variant: number }) {
  const url = useMemo(
    () => slidePictureUrl(text, rowId, variant, pictureSizeFor(window.innerWidth, window.innerHeight)),
    [text, rowId, variant],
  );
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  useEffect(() => setState('loading'), [url]);
  if (!url) return null;
  return (
    <>
      {/* A picture made elsewhere on request: next/image would fetch it again through this site's server. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={url}
        src={url}
        alt=""
        className="slideshow-picture"
        data-shown={state === 'shown'}
        onLoad={() => setState('shown')}
        onError={() => {
          setState('failed');
          logger.warn({ rowId }, 'slideshow: the picture could not be made (Pollinations.ai)');
        }}
      />
      {state !== 'shown' && (
        <p className="slideshow-picture-state" role="status">
          {state === 'loading' ? 'Painting a picture…' : 'No picture this time (the picture service did not answer).'}
        </p>
      )}
    </>
  );
}

function SlideshowControls({ position, count, playing, prefs, fullScreen, canEdit, onAction, onAnotherPicture }: {
  position: number;
  count: number;
  playing: boolean;
  prefs: SlideshowPrefs;
  fullScreen: boolean;
  canEdit: boolean;
  onAction: (action: SlideAction) => void;
  onAnotherPicture: () => void;
}) {
  return (
    <div className="slideshow-controls" role="toolbar" aria-label="Slideshow controls">
      <span className="slideshow-position" aria-live="polite">{position.toLocaleString()} / {count.toLocaleString()}</span>
      <button type="button" onClick={() => onAction('play')} aria-pressed={playing} title={playing ? 'Pause (P)' : 'Play (P)'} disabled={prefs.seconds <= 0}>
        {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
        <span className="slideshow-control-label">{playing ? 'Pause' : 'Play'}</span>
      </button>
      <label className="slideshow-seconds" title="Seconds per slide when playing">
        <select
          aria-label="Seconds per slide"
          value={prefs.seconds}
          onChange={(event) => updatePrefs({ seconds: Number(event.target.value) })}
        >
          {SLIDE_SECONDS.map((seconds) => <option key={seconds} value={seconds}>{seconds === 0 ? 'By hand' : `${seconds} s`}</option>)}
        </select>
      </label>
      <button type="button" onClick={() => onAction('shuffle')} aria-pressed={prefs.shuffle} title="Shuffle the order (S)">
        <Shuffle size={16} aria-hidden /><span className="slideshow-control-label">Shuffle</span>
      </button>
      <button type="button" onClick={() => onAction('nameOnly')} aria-pressed={showsNameOnly(prefs)} title="Only the full name: no path, no other cells (N)">
        <Type size={16} aria-hidden /><span className="slideshow-control-label">Name only</span>
      </button>
      <button type="button" onClick={() => onAction('path')} aria-pressed={prefs.path} title="Show where the node is: its ancestors, up to its parent (B)">
        <Route size={16} aria-hidden /><span className="slideshow-control-label">Path</span>
      </button>
      <button type="button" onClick={() => onAction('details')} aria-pressed={prefs.details} title="Show the node’s other cells (D)">
        <List size={16} aria-hidden /><span className="slideshow-control-label">Details</span>
      </button>
      <button type="button" onClick={() => onAction('pictures')} aria-pressed={prefs.pictures} title="A picture made from each node’s name, by Pollinations.ai: the name is sent there (I)">
        <ImageIcon size={16} aria-hidden /><span className="slideshow-control-label">Pictures</span>
      </button>
      {prefs.pictures && (
        <button type="button" onClick={onAnotherPicture} title="Another picture for this slide">
          <RefreshCw size={16} aria-hidden /><span className="sr-only">Another picture</span>
        </button>
      )}
      <button type="button" onClick={() => onAction('edit')} disabled={!canEdit} title="Edit the name (Enter); double-click any cell to edit it">
        <Pencil size={16} aria-hidden /><span className="slideshow-control-label">Edit</span>
      </button>
      <button type="button" onClick={() => onAction('focus')} title="Focus: only the slide, no controls (H); Esc or a tap brings them back">
        <Focus size={16} aria-hidden /><span className="slideshow-control-label">Focus</span>
      </button>
      <button type="button" onClick={() => onAction('fullScreen')} aria-pressed={fullScreen} title={fullScreen ? 'Leave full screen (F)' : 'Full screen (F)'}>
        {fullScreen ? <Shrink size={16} aria-hidden /> : <Expand size={16} aria-hidden />}
        <span className="slideshow-control-label">Full screen</span>
      </button>
    </div>
  );
}

/**
 * The browser's full screen, of the whole page (the slideshow covers it; the editor's prompts, toasts and menus,
 * on <body>, stay visible, which they would not with only the slideshow full screen).
 */
function useFullScreen() {
  const [active, setActive] = useState(() => typeof document !== 'undefined' && Boolean(document.fullscreenElement));
  const enteredRef = useRef(false);
  useEffect(() => {
    const follow = () => setActive(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', follow);
    return () => document.removeEventListener('fullscreenchange', follow);
  }, []);
  const toggle = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch((error: unknown) => logger.warn({ error: String(error) }, 'slideshow: could not leave full screen'));
      return;
    }
    if (!document.documentElement.requestFullscreen) {
      toast.info('This browser has no full screen for pages.');
      return;
    }
    enteredRef.current = true;
    void document.documentElement.requestFullscreen().catch((error: unknown) => {
      enteredRef.current = false;
      logger.warn({ error: String(error) }, 'slideshow: full screen refused');
      toast.info('The browser did not allow full screen.');
    });
  }, []);
  /** Leaves the full screen the slideshow entered (not one the user had already). */
  const leave = useCallback(() => {
    if (enteredRef.current && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    enteredRef.current = false;
  }, []);
  return useMemo(() => ({ active, toggle, leave }), [active, toggle, leave]);
}
