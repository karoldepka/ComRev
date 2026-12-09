import type { KeyboardEvent } from 'react';

const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSERS = new Set(Object.values(CLOSING));

/** The character just after a collapsed caret, if it sits in a text node. */
function charAfterCaret(selection: Selection): string {
  const node = selection.focusNode;
  if (!selection.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE) return '';
  return (node.textContent ?? '').charAt(selection.focusOffset);
}

/**
 * In a contenteditable editor: typing ( [ { also inserts the closing ) ] } after the caret (around the selection
 * when there is one); typing a closer just before the same closer steps over it. Goes through `insertText`, so
 * Ctrl+Z undoes it as typing. Returns whether the key was handled.
 */
export function handleAutoClosePair(e: KeyboardEvent<HTMLElement>): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return false;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const closer = CLOSING[e.key];
  if (closer) {
    e.preventDefault();
    const selected = selection.toString();
    document.execCommand('insertText', false, e.key + selected + closer);
    selection.modify('move', 'backward', 'character');
    return true;
  }
  if (CLOSERS.has(e.key) && charAfterCaret(selection) === e.key) {
    e.preventDefault();
    selection.modify('move', 'forward', 'character');
    return true;
  }
  return false;
}
