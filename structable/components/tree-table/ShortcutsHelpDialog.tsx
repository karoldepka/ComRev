'use client';

import DialogCloseButton from '../ui/DialogCloseButton';
import * as Dialog from '@radix-ui/react-dialog';
import { useMemo, useState } from 'react';
import ClosestNote from '../ClosestNote';
import SearchField from '../SearchField';
import { named, searchList } from '../../utils/listSearch';
import { SHORTCUT_HINTS } from './outliner';
import { commandHelp } from './tableCommands';

type Shortcut = { keys: string; action: string };
type Section = { title: string; shortcuts: Shortcut[] };

/** Every table shortcut, grouped; outliner keys come from SHORTCUT_HINTS so menus and help never disagree. */
export const SHORTCUT_SECTIONS: Section[] = [
  {
    title: 'Move around',
    shortcuts: [
      { keys: '← ↑ → ↓', action: 'Move the cursor (← in the first column: to the parent)' },
      { keys: 'Home', action: 'To the node names (tree column) of this row' },
      { keys: 'End', action: 'To the last column of this row' },
      { keys: 'Ctrl+Home', action: 'To the top-left cell' },
      { keys: 'Ctrl+End', action: 'To the bottom-right cell' },
      { keys: 'Ctrl+← / Ctrl+→', action: 'To the first / last column' },
      { keys: 'Ctrl+↑ / Ctrl+↓', action: 'To the first / last row' },
      { keys: 'PageUp / PageDown', action: 'Up / down by a screenful of rows' },
      { keys: SHORTCUT_HINTS.zoomIn, action: 'Zoom into the node' },
      { keys: SHORTCUT_HINTS.zoomOut, action: 'Zoom out to the parent' },
      { keys: 'Ctrl+Alt+F', action: 'Search everything; before typing: the recently used nodes' },
      commandHelp('menu'),
      commandHelp('showCursor'),
    ],
  },
  {
    title: 'Select',
    shortcuts: [
      { keys: 'Shift + any move key', action: 'Select from the current cell to there' },
      { keys: 'Shift+Space', action: 'Select the whole row' },
      { keys: 'Ctrl+Space', action: 'Select the whole column' },
      { keys: 'Ctrl+A', action: 'Select all children' },
      { keys: 'Esc', action: 'Keep only the cursor’s cell selected' },
    ],
  },
  {
    title: 'Edit',
    shortcuts: [
      { keys: SHORTCUT_HINTS.newItem, action: 'New item at the end (the + button)' },
      { keys: 'Enter or F2', action: 'Edit the cell (a yes/no cell toggles)' },
      { keys: 'Ctrl+S', action: 'Save the edit without leaving the editor' },
      { keys: 'Alt+Enter or Menu key', action: 'The cell’s / node’s menu' },
      commandHelp('columnMenu'),
      { keys: 'Delete', action: 'Delete the selected nodes (asks first)' },
      { keys: SHORTCUT_HINTS.undo, action: 'Undo your last change (edits, moves, indents, adding, deleting, completing)' },
      { keys: SHORTCUT_HINTS.redo, action: 'Redo what was undone' },
      { keys: SHORTCUT_HINTS.duplicate, action: 'Duplicate the nodes (each copy right below its original)' },
      { keys: SHORTCUT_HINTS.copy, action: 'Copy the nodes' },
      { keys: SHORTCUT_HINTS.cut, action: 'Cut the nodes' },
      { keys: SHORTCUT_HINTS.pasteInside, action: 'Paste inside the node (copied nodes, lines of text as an indented outline, or OPML from Workflowy)' },
      { keys: 'Ctrl+C / X / V in other columns', action: 'Copy, cut, paste the cell values (to and from spreadsheets; see Settings)' },
      { keys: 'Backspace in other columns', action: 'Clear the selected cells' },
      { keys: 'Ctrl+D', action: 'Fill down: the top selected value into the selected cells below it' },
      { keys: 'Alt+R', action: 'Fill right: the leftmost selected value into the selected cells right of it' },
      { keys: 'Ctrl+H', action: 'Find and replace (in the selected cells, or all shown)' },
      { keys: 'Ctrl+; / Ctrl+Shift+;', action: 'Today’s date / the time (with Ctrl+Alt+Shift+;: both), into the selected cells or at the caret' },
      { keys: 'Ctrl+Alt+D while editing', action: 'Insert a drawing (a whiteboard in the cell, shown as its picture; click it to draw). Also in the cell’s menu' },
      { keys: 'Ctrl+Alt+M while editing', action: 'Comment on the selected text (the buttons over the selection add a note too)' },
      { keys: 'Ctrl+B / I / U, Ctrl+Shift+X / H', action: 'Bold, italic, underline, strikethrough, highlight the selected text (while editing; again to remove)' },
      { keys: 'Ctrl+Shift+1 … 4', action: 'Text styles of the selected text (while editing; again to remove)' },
      { keys: 'Backspace or Delete', action: 'While editing: remove the picture or link next to the caret, or the one clicked' },
      { keys: 'Alt+Shift+→ / ←', action: 'While editing: make the clicked picture larger / smaller (or drag its corner)' },
    ],
  },
  {
    title: 'Outline',
    shortcuts: [
      { keys: SHORTCUT_HINTS.addSibling, action: 'Add a node below' },
      { keys: SHORTCUT_HINTS.addChild, action: 'Add a child node' },
      { keys: SHORTCUT_HINTS.indent, action: 'Indent' },
      { keys: SHORTCUT_HINTS.outdent, action: 'Outdent' },
      { keys: `${SHORTCUT_HINTS.moveUp} / ${SHORTCUT_HINTS.moveDown}`, action: 'Move the node up / down' },
      commandHelp('moveFirst'),
      commandHelp('moveLast'),
      { keys: SHORTCUT_HINTS.collapse, action: 'Collapse' },
      { keys: SHORTCUT_HINTS.expand, action: 'Expand' },
      { keys: SHORTCUT_HINTS.collapseAll, action: 'Collapse with everything under it' },
      { keys: SHORTCUT_HINTS.expandAll, action: 'Expand with everything under it' },
      { keys: SHORTCUT_HINTS.moveInto, action: 'Move into another node' },
      { keys: SHORTCUT_HINTS.addExistingChild, action: 'Add an existing node as a child' },
      { keys: SHORTCUT_HINTS.toggleDone, action: 'Mark complete / not complete' },
      { keys: SHORTCUT_HINTS.toggleTimer, action: 'Start / stop the timer' },
      { keys: SHORTCUT_HINTS.share, action: 'Share' },
      commandHelp('classes'),
      commandHelp('properties'),
    ],
  },
  {
    title: 'Slideshow',
    shortcuts: [
      commandHelp('slideshow'),
      { keys: '→ / ← or Space / Shift+Space', action: 'In the slideshow: next / previous (or swipe)' },
      { keys: 'Enter or F2', action: 'In the slideshow: edit the name (double-click any cell to edit it)' },
      { keys: 'P / S / I / F', action: 'In the slideshow: play, shuffle, pictures, full screen' },
      { keys: 'H', action: 'In the slideshow: focus, only the slide (Esc or a tap brings the controls back)' },
      { keys: 'N / B / D', action: 'In the slideshow: name only, path (the ancestors), details (the other cells)' },
    ],
  },
  {
    title: 'More',
    shortcuts: (['comment', 'note', 'valueNote', 'copyLink', 'pin', 'history', 'hideNodes', 'hideColumns', 'export', 'import', 'recycleBin', 'aiFill', 'chat', 'settings'] as const).map(commandHelp),
  },
];

export const SHORTCUTS_HELP_HINT = 'Ctrl+/';

/** The sections with only the shortcuts found by their keys or action. */
function sectionsMatching(search: string): { sections: Section[]; closest: boolean } {
  const { items, closest } = searchList(SHORTCUT_SECTIONS.flatMap((section) => section.shortcuts), search, ({ keys, action }) => named(keys, action));
  const found = new Set(items);
  const sections = SHORTCUT_SECTIONS
    .map((section) => ({ ...section, shortcuts: section.shortcuts.filter((shortcut) => found.has(shortcut)) }))
    .filter((section) => section.shortcuts.length > 0);
  return { sections, closest };
}

/** The list of keyboard shortcuts (Ctrl+/ or ? in the table). */
export default function ShortcutsHelpDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [search, setSearch] = useState('');
  const { sections, closest } = useMemo(() => sectionsMatching(search), [search]);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop">
          <Dialog.Content className="dialog shortcuts-dialog">
            <Dialog.Close asChild><DialogCloseButton /></Dialog.Close>
            <Dialog.Title className="dialog-title">Keyboard shortcuts</Dialog.Title>
            <Dialog.Description className="dialog-context">On a Mac, Cmd works where Ctrl is shown.</Dialog.Description>
            <SearchField value={search} onChange={setSearch} placeholder="Find a shortcut…" label="Find a shortcut" onEscape={() => onOpenChange(false)} autoFocus />
            <ClosestNote query={search} closest={closest} />
            {sections.length === 0 && <p className="dialog-context">No shortcut matches.</p>}
            {sections.map((section) => (
              <section key={section.title} className="shortcuts-section">
                <h3 className="shortcuts-section-title">{section.title}</h3>
                <dl className="shortcuts-list">
                  {section.shortcuts.map((shortcut) => (
                    <div key={shortcut.keys + shortcut.action} className="shortcuts-item">
                      <dt><kbd>{shortcut.keys}</kbd></dt>
                      <dd>{shortcut.action}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
