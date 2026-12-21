'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { MessageSquare, StickyNote } from 'lucide-react';
import { toast } from 'sonner';
import { copiedCellsFromHtml } from '../services/cellClipboard';
import { clipboardImageSources, clipboardImages } from '../services/fileStore';
import { settings$ } from '../services/settings';
import { insertEditorDrawing, insertEditorImages, insertUrlPreview, singleUrl } from '../utils/embeddedCells';
import { openClickedBoard } from '../utils/boardCellElements';
import { boardOfAddress, newDrawing, openBoardInDialog } from '../services/boardCells';
import { showProblem } from './problemToast';
import { handleEmbeddedCellClick, handleEmbeddedCellKey, isOnRemoveButton } from '../utils/embeddedCellEditing';
import { editorValue, fillEditor, insertCellText, insertHtmlWithImages, toggleFormat, type ExtraFormat } from '../utils/richText';
import { TEXT_STYLES, selectedTextStyle, textStyleShortcut, toggleTextStyle, type TextStyle } from '../utils/textStyles';
import { handleAutoClosePair } from './tree-table/autoClosePairs';
import { nowShortcut, nowText } from './tree-table/insertNow';
import DiscardChangesPrompt from './DiscardChangesPrompt';

type Props = {
  /** The text to edit (formatting tags and image links included); read once, when the editor appears. */
  value: string;
  className?: string;
  'aria-label'?: string;
  /** Shown while empty. */
  placeholder?: string;
  /** Why pasted images can't go in (e.g. "Stars can't hold images."); unset: they go in at the caret. */
  imagesRefused?: string;
  /** A date column: Ctrl+; types "today" / "now" (what its editor reads as a date), not a date as text. */
  timestamp?: boolean;
  /** The text after every change (formatting tags included). */
  onInput?: (text: string) => void;
  /** Keys of the place it is in, before the editor's own; true: handled. */
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => boolean;
  /** Enter. */
  onCommit: () => void;
  /** Escape. */
  onCancel: () => void;
  /** The text as stored: Escape with changes from it asks before throwing them away (unset: Escape just cancels). */
  savedText?: string;
  /**
   * Rendered on <body>, above every toolbar (phones: a cell's editor must never be hidden under a bar or cut off by the
   * table's scrolling); where it goes is up to `onPrepared` (see floatOverCell).
   */
  floating?: boolean;
  /** Ctrl+S: save, staying in the editor. */
  onSave?: () => void;
  onBlur?: () => void;
  /** The element on every render (null when it goes), e.g. for a ref. */
  elementRef?: (element: HTMLDivElement | null) => void;
  /** Once, filled but before it takes focus (e.g. to place it over a cell). */
  onPrepared?: (element: HTMLDivElement) => void;
  /** A comment or note on the selected text (Ctrl+Alt+M, or the buttons over the selection); unset: none offered. */
  onRemarkOnSelection?: (kind: 'comment' | 'note', quote: string, at: { top: number; left: number }) => void;
};

/** A stored text as the editor gives it back (formatting written its way), to tell whether anything was changed. */
function asEdited(text: string): string {
  const scratch = document.createElement('div');
  fillEditor(scratch, text);
  return editorValue(scratch);
}

/** Keys that only modify others: pressed while asked, they neither answer nor dismiss the question. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

/** Longest chunk of text a remark quotes. */
const MAX_QUOTE_CHARS = 500;

/** The text selected in `editor` and where it is on screen (null: nothing selected there). */
function selectionIn(editor: HTMLElement | null): { quote: string; rect: DOMRect } | null {
  const selection = window.getSelection();
  if (!editor || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return null;
  const quote = selection.toString().replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE_CHARS);
  return quote ? { quote, rect: range.getBoundingClientRect() } : null;
}

type Selected = { quote: string; rect: DOMRect; style?: TextStyle };

/** Keeps the selection (a press would move the caret). */
const keepSelection = (event: { preventDefault: () => void }) => event.preventDefault();

const stopHere = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** One button per text style, each looking like what it does. */
function TextStyleButtons({ current }: { current?: TextStyle }) {
  return TEXT_STYLES.map((style) => (
    <button
      key={style.name}
      type="button"
      aria-pressed={current === style.name}
      aria-label={`${style.label} text`}
      title={`${style.label} (${textStyleShortcut(style)})`}
      onMouseDown={keepSelection}
      onClick={() => toggleTextStyle(style.name)}
    >
      <span className={style.className}>{style.label}</span>
    </button>
  ));
}

/** About how wide the toolbar is: kept on screen next to a selection near the right edge. */
const TOOLBAR_WIDTH = { styles: 290, remarks: 160 };

/** Buttons over the selected text: its style, and a comment / note on it. */
function SelectionToolbar({ editorRef, styles, onRemark }: {
  editorRef: RefObject<HTMLDivElement | null>;
  styles: boolean;
  onRemark: Props['onRemarkOnSelection'];
}) {
  const [selected, setSelected] = useState<Selected | null>(null);
  useEffect(() => {
    const update = () => {
      const selection = selectionIn(editorRef.current);
      setSelected(selection && { ...selection, style: selectedTextStyle() });
    };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [editorRef]);
  if (!selected || (!styles && !onRemark)) return null;
  const width = (styles ? TOOLBAR_WIDTH.styles : 0) + (onRemark ? TOOLBAR_WIDTH.remarks : 0);
  const at = { top: selected.rect.bottom + 6, left: selected.rect.left };
  const button = (kind: 'comment' | 'note') => (
    <button
      type="button"
      onMouseDown={keepSelection}
      onClick={() => onRemark?.(kind, selected.quote, at)}
      title={kind === 'comment' ? 'Comment on the selected text (Ctrl+Alt+M)' : 'Note on the selected text'}
    >
      {kind === 'comment' ? <MessageSquare size={14} /> : <StickyNote size={14} />}
      {kind === 'comment' ? 'Comment' : 'Note'}
    </button>
  );
  return createPortal(
    <div
      className="selection-toolbar"
      style={{ top: Math.max(4, selected.rect.top - 38), left: Math.max(4, Math.min(selected.rect.left, window.innerWidth - width)) }}
      role="toolbar"
      aria-label="Selected text"
      // Drawn over the page, but to React inside the cell: a press here is not a press on the cell (it would end the edit).
      onPointerDown={stopHere}
      onMouseDown={stopHere}
      onClick={stopHere}
      onDoubleClick={stopHere}
    >
      {styles && <TextStyleButtons current={selected.style} />}
      {styles && onRemark && <span className="selection-toolbar-divider" />}
      {onRemark && button('comment')}
      {onRemark && button('note')}
    </div>,
    document.body,
  );
}

/** Ctrl+Shift+H highlights, Ctrl+Shift+X strikes through (as in Notion / Slack); Ctrl+B / I / U are the browser's own. */
const FORMAT_SHORTCUTS: Record<string, ExtraFormat> = { KeyH: 'highlight', KeyX: 'strike' };

function formatShortcut(event: KeyboardEvent<HTMLDivElement>): ExtraFormat | undefined {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return undefined;
  return FORMAT_SHORTCUTS[event.code];
}

/** Ctrl+Shift+1…4: the text styles. */
function styleShortcut(event: KeyboardEvent<HTMLDivElement>): TextStyle | undefined {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return undefined;
  return TEXT_STYLES.find((style) => event.code === `Digit${style.digit}`)?.name;
}

/** How long a just-opened editor is kept in view while the table settles (rows sliding, a new node placed). */
const SETTLE_MS = 600;

/** The nearest ancestor that scrolls vertically (else the page). */
function scrollParentOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return null;
}

/**
 * Keeps a just-opened editor wholly in view for a moment: a node added at the bottom edge opens its editor below
 * the visible part, and rows still moving into place (or a menu closing) may push it out again after one scroll.
 */
function keepInViewWhileSettling(element: HTMLElement): void {
  const until = performance.now() + SETTLE_MS;
  const check = () => {
    if (!element.isConnected || performance.now() > until) return;
    const box = element.getBoundingClientRect();
    const view = scrollParentOf(element)?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const fits = box.height <= view.bottom - view.top;
    if (fits && (box.bottom > view.bottom + 1 || box.top < view.top - 1)) element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}

/**
 * The one editor of everything editable as text: table cells, and names in dialogs (Add node, column properties…).
 * Rich text (formatting, pasted images shown as thumbnails), Ctrl+; for the date, closing brackets (a setting);
 * Enter commits, Escape cancels, Ctrl+S saves and stays.
 */
export default function CellEditor({
  value, className, imagesRefused, timestamp = false, onInput, onKeyDown, onCommit, onCancel, savedText, floating = false, onSave, onBlur, elementRef, onPrepared,
  onRemarkOnSelection, 'aria-label': ariaLabel, placeholder,
}: Props) {
  /** Escape was pressed with changes: asking whether to throw them away. */
  const [askingDiscard, setAskingDiscard] = useState(false);
  const hasChanges = (editor: HTMLElement) => savedText !== undefined && editorValue(editor) !== asEdited(savedText);
  const discard = () => { setAskingDiscard(false); onCancel(); };
  const saveAndClose = () => { setAskingDiscard(false); onCommit(); };
  const editorRef = useRef<HTMLDivElement | null>(null);
  /** Set up once per element: the ref runs again on every re-render, and refilling then would lose the typing. */
  const preparedRef = useRef<HTMLDivElement | null>(null);
  /** The paste comes from Ctrl+Shift+V (paste as typed: a web address stays an address). */
  const plainPasteRef = useRef(false);

  const prepare = (element: HTMLDivElement | null) => {
    editorRef.current = element;
    elementRef?.(element);
    if (!element || preparedRef.current === element) return;
    preparedRef.current = element;
    fillEditor(element, value);
    onPrepared?.(element);
    element.focus();
    // A floating editor keeps itself in sight (it follows its cell).
    if (!floating) keepInViewWhileSettling(element);
    // The caret at the end.
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  /** The keys while asked about unsaved changes: Esc discards, Enter saves; true when the key answered. */
  const answerDiscardQuestion = (event: KeyboardEvent<HTMLDivElement>): boolean => {
    if (!askingDiscard || MODIFIER_KEYS.has(event.key)) return false;
    if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault();
      if (event.key === 'Escape') discard();
      else saveAndClose();
      return true;
    }
    // Anything else: back to editing, the key doing what it does.
    setAskingDiscard(false);
    return false;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (answerDiscardQuestion(event)) return;
    plainPasteRef.current = (event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyV';
    if (onSave && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === 'KeyS') {
      event.preventDefault();
      onSave();
      return;
    }
    if (onRemarkOnSelection && (event.ctrlKey || event.metaKey) && event.altKey && event.code === 'KeyM') {
      const selected = selectionIn(event.currentTarget);
      if (selected) {
        event.preventDefault();
        onRemarkOnSelection('comment', selected.quote, { top: selected.rect.bottom + 6, left: selected.rect.left });
        return;
      }
    }
    if (handleEmbeddedCellKey(event.currentTarget, event)) {
      event.preventDefault();
      return;
    }
    const format = formatShortcut(event);
    if (format) {
      event.preventDefault();
      toggleFormat(format);
      return;
    }
    const style = styleShortcut(event);
    if (style) {
      event.preventDefault();
      toggleTextStyle(style);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && event.code === 'KeyD') {
      event.preventDefault();
      if (imagesRefused) { toast.info(imagesRefused.replace('images', 'drawings')); return; }
      const editor = event.currentTarget;
      void newDrawing()
        .then((boardId) => {
          insertEditorDrawing(editor, boardId);
          openBoardInDialog(boardId);
        })
        .catch((error: unknown) => showProblem('Could not make a drawing', error));
      return;
    }
    const now = nowShortcut(event);
    if (now) {
      // At the caret, as typed (one more edit of the text, undone with it).
      event.preventDefault();
      document.execCommand('insertText', false, nowText(now, timestamp));
      return;
    }
    if (onKeyDown?.(event)) return;
    if (settings$.value.closeBrackets && handleAutoClosePair(event)) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      onCommit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (hasChanges(event.currentTarget)) setAskingDiscard(true);
      else onCancel();
    }
  };

  const classes = ['cell-editor', floating && 'cell-editor-floating', className].filter(Boolean).join(' ');
  const editor = (
    <div
      ref={prepare}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label={ariaLabel}
      data-placeholder={placeholder}
      className={classes}
      // A click in the editor places the caret; it is not a click on what is behind it (a cell would end the edit).
      onClick={(event) => {
        event.stopPropagation();
        if (openClickedBoard(event.target, event.currentTarget)) return;
        handleEmbeddedCellClick(event.currentTarget, event.target);
      }}
      onMouseDown={(event) => { if (isOnRemoveButton(event.target)) event.preventDefault(); }}
      onDoubleClick={(event) => event.stopPropagation()}
      onInput={(event) => onInput?.(editorValue(event.currentTarget))}
      onPaste={(event) => {
        // An image goes into the text where the caret is (kept on the device, then uploaded).
        const images = clipboardImages(event.clipboardData);
        if (images.length > 0) {
          event.preventDefault();
          if (imagesRefused) { toast.info(imagesRefused); return; }
          insertEditorImages(images);
          return;
        }
        // Cells copied in this app: one text cell goes in as it is (formatting, pictures, links); else as plain text.
        const cells = copiedCellsFromHtml(event.clipboardData.getData('text/html'));
        if (cells) {
          event.preventDefault();
          const [value] = cells.values.flat();
          const asItIs = cells.values.flat().length === 1 && typeof value === 'string' && !plainPasteRef.current && !imagesRefused;
          insertCellText(event.currentTarget, asItIs ? value : event.clipboardData.getData('text/plain').replace(/\r\n/g, '\n'));
          return;
        }
        // Pictures in copied HTML (part of a web page): kept as files too, with the words around them.
        if (!plainPasteRef.current && clipboardImageSources(event.clipboardData).length > 0) {
          event.preventDefault();
          if (imagesRefused) { toast.info(imagesRefused); return; }
          insertHtmlWithImages(event.currentTarget, event.clipboardData.getData('text/html'));
          return;
        }
        // A web address becomes the page's preview (its title and picture); Ctrl+Shift+V pastes it as typed.
        const url = singleUrl(event.clipboardData.getData('text/plain'));
        if (!url || plainPasteRef.current || imagesRefused) return;
        // A board's address (copied from its page) becomes the drawing itself, as a picture's file does.
        const boardId = boardOfAddress(url);
        if (boardId) {
          event.preventDefault();
          insertEditorDrawing(event.currentTarget, boardId);
          return;
        }
        if (!settings$.value.urlPreviewOnPaste) return;
        event.preventDefault();
        insertUrlPreview(event.currentTarget, url);
      }}
      // Into the name of a picture in it is not out of the editor.
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) onBlur?.(); }}
      onKeyDown={handleKeyDown}
    />
  );

  return (
    <>
    <SelectionToolbar editorRef={editorRef} styles={!imagesRefused} onRemark={onRemarkOnSelection} />
    {askingDiscard && editorRef.current && (
      <DiscardChangesPrompt editor={editorRef.current} onDiscard={discard} onSave={saveAndClose} onKeepEditing={() => setAskingDiscard(false)} />
    )}
    {floating ? createPortal(editor, document.body) : editor}
    </>
  );
}
