'use client';

import { useRef, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { clipboardImages } from '../services/fileStore';
import { settings$ } from '../services/settings';
import { insertEditorImages, insertUrlPreview, singleUrl } from '../utils/embeddedCells';
import { editorValue, fillEditor } from '../utils/richText';
import { handleAutoClosePair } from './tree-table/autoClosePairs';
import { nowShortcut, nowText } from './tree-table/insertNow';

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
  /** Ctrl+S: save, staying in the editor. */
  onSave?: () => void;
  onBlur?: () => void;
  /** The element on every render (null when it goes), e.g. for a ref. */
  elementRef?: (element: HTMLDivElement | null) => void;
  /** Once, filled but before it takes focus (e.g. to place it over a cell). */
  onPrepared?: (element: HTMLDivElement) => void;
};

/**
 * The one editor of everything editable as text: table cells, and names in dialogs (Add node, column properties…).
 * Rich text (formatting, pasted images shown as thumbnails), Ctrl+; for the date, closing brackets (a setting);
 * Enter commits, Escape cancels, Ctrl+S saves and stays.
 */
export default function CellEditor({
  value, className, imagesRefused, timestamp = false, onInput, onKeyDown, onCommit, onCancel, onSave, onBlur, elementRef, onPrepared,
  'aria-label': ariaLabel, placeholder,
}: Props) {
  /** Set up once per element: the ref runs again on every re-render, and refilling then would lose the typing. */
  const preparedRef = useRef<HTMLDivElement | null>(null);
  /** The paste comes from Ctrl+Shift+V (paste as typed: a web address stays an address). */
  const plainPasteRef = useRef(false);

  const prepare = (element: HTMLDivElement | null) => {
    elementRef?.(element);
    if (!element || preparedRef.current === element) return;
    preparedRef.current = element;
    fillEditor(element, value);
    onPrepared?.(element);
    element.focus();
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

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    plainPasteRef.current = (event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyV';
    if (onSave && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === 'KeyS') {
      event.preventDefault();
      onSave();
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
      onCancel();
    }
  };

  return (
    <div
      ref={prepare}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label={ariaLabel}
      data-placeholder={placeholder}
      className={className ? `cell-editor ${className}` : 'cell-editor'}
      // A click in the editor places the caret; it is not a click on what is behind it (a cell would end the edit).
      onClick={(event) => event.stopPropagation()}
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
        // A web address becomes the page's preview (its title and picture); Ctrl+Shift+V pastes it as typed.
        const url = singleUrl(event.clipboardData.getData('text/plain'));
        if (!url || plainPasteRef.current || imagesRefused || !settings$.value.urlPreviewOnPaste) return;
        event.preventDefault();
        insertUrlPreview(event.currentTarget, url);
      }}
      onBlur={onBlur}
      onKeyDown={handleKeyDown}
    />
  );
}
