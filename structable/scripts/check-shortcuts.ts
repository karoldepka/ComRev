/** Checks the keyboard shortcuts of commands: npx tsx scripts/check-shortcuts.ts */
import assert from 'node:assert/strict';
import { SHORTCUT_HINTS } from '../components/tree-table/outliner';
import { allCommandHints, appCommandOf, commandHint, tableCommandOf } from '../components/tree-table/tableCommands';

const press = (code: string, ...held: ('ctrl' | 'meta' | 'alt' | 'shift')[]) =>
  ({ code, ctrlKey: held.includes('ctrl'), metaKey: held.includes('meta'), altKey: held.includes('alt'), shiftKey: held.includes('shift') });

assert.equal(commandHint('pin'), 'Alt+Shift+P');
assert.equal(commandHint('hideNodes'), 'Ctrl+Alt+9');
assert.equal(tableCommandOf(press('KeyP', 'alt')), 'properties');
assert.equal(tableCommandOf(press('KeyP', 'alt', 'shift')), 'pin');
assert.equal(tableCommandOf(press('KeyM', 'meta', 'alt')), 'comment');
assert.equal(tableCommandOf(press('KeyP')), undefined);
// Polish ć, ł (right Alt = Ctrl+Alt) are letters, not commands.
assert.equal(tableCommandOf(press('KeyC', 'ctrl', 'alt')), undefined);
assert.equal(tableCommandOf(press('KeyL', 'ctrl', 'alt')), undefined);
assert.equal(appCommandOf(press('Comma', 'alt')), 'settings');

const hints = allCommandHints();
assert.equal(new Set(hints).size, hints.length, 'two commands have the same keys');
const outliner = Object.values(SHORTCUT_HINTS).flatMap((hint) => hint.split(/ or |, /));
assert.deepEqual(hints.filter((hint) => outliner.includes(hint)), [], 'already taken');

/** What Chrome, Edge and Firefox use (Windows, Linux); a page cannot have some of these at all. */
const BROWSER_KEYS = [
  ...'ABDEFGHJKLMNOPRSTUW'.split('').map((letter) => `Ctrl+${letter}`), ...'ABDIJKMNOPTVW'.split('').map((letter) => `Ctrl+Shift+${letter}`),
  ...'0123456789'.split('').flatMap((digit) => [`Ctrl+${digit}`, `Alt+${digit}`]), 'Alt+D', 'Alt+E', 'Alt+F', 'Alt+←', 'Alt+→', 'Alt+Home',
  'Alt+Shift+I', 'Alt+Shift+T', 'Alt+Shift+B', 'F1', 'F3', 'F5', 'F6', 'F7', 'F11', 'F12', 'Shift+F5', 'Shift+F10', 'Alt+F4',
];
assert.deepEqual(hints.filter((hint) => BROWSER_KEYS.includes(hint)), [], 'the browser uses it');

console.log('shortcut checks passed');
