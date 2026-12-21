/**
 * Keyboard shortcuts of the table's commands, in one place: the keys are matched, shown in menus and listed in the
 * help from here. Only combinations browsers leave free: Alt with a letter (never D, E or F: the address bar and
 * the browser's menu; nor the digits: tabs on Linux), Alt+Shift, Ctrl+Alt. Keys go by their place on the keyboard
 * (`code`), so Alt+letter works on layouts where it types a sign.
 */

type Keys = { code: string; ctrl?: true; alt?: true; shift?: true };
type KeyLike = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;
type Shortcut = { keys: Keys; action: string };

const TABLE_COMMANDS = {
  properties: { keys: { code: 'KeyP', alt: true }, action: 'Properties of the node' },
  classes: { keys: { code: 'KeyC', alt: true }, action: 'Choose the node’s classes' },
  copyLink: { keys: { code: 'KeyL', alt: true }, action: 'Copy a link to the node (in other columns: to the cell)' },
  pin: { keys: { code: 'KeyP', alt: true, shift: true }, action: 'Pin the node to the top bar / unpin' },
  comment: { keys: { code: 'KeyM', ctrl: true, alt: true }, action: 'Comment on the selected cells (on #: on the nodes)' },
  note: { keys: { code: 'F2', shift: true }, action: 'Note on the selected cells (on #: on the nodes)' },
  history: { keys: { code: 'KeyH', alt: true, shift: true }, action: 'History of the cell (on #: of the node)' },
  valueNote: { keys: { code: 'KeyN', alt: true }, action: 'Note on the cell’s value, of any type (true, a number, a date…), shown with it' },
  columnMenu: { keys: { code: 'KeyM', alt: true }, action: 'The column’s menu (sort, filter…)' },
  hideNodes: { keys: { code: 'Digit9', ctrl: true, alt: true }, action: 'Hide the selected nodes (Ctrl+Z shows them again)' },
  hideColumns: { keys: { code: 'Digit0', ctrl: true, alt: true }, action: 'Hide the selected columns (Ctrl+Z shows them again)' },
  moveFirst: { keys: { code: 'ArrowUp', alt: true, shift: true }, action: 'Move the node to the top of its list' },
  moveLast: { keys: { code: 'ArrowDown', alt: true, shift: true }, action: 'Move the node to the end of its list' },
  showCursor: { keys: { code: 'Backspace', ctrl: true }, action: 'Scroll back to the cursor' },
  export: { keys: { code: 'KeyE', alt: true, shift: true }, action: 'Export (CSV, Markdown, OPML, text)' },
  import: { keys: { code: 'KeyI', alt: true, shift: true }, action: 'Import a file (CSV, TSV, OPML, Markdown, text)' },
  recycleBin: { keys: { code: 'KeyR', alt: true, shift: true }, action: 'Recycle bin' },
  slideshow: { keys: { code: 'KeyS', alt: true, shift: true }, action: 'Slideshow of the nodes shown (or the selected ones), one at a time' },
  aiFill: { keys: { code: 'KeyF', alt: true, shift: true }, action: 'AI fill: a local model looks things up and fills cells (each with a note), adds columns or rows' },
} satisfies Record<string, Shortcut>;

export type TableCommand = keyof typeof TABLE_COMMANDS;

/** Shortcuts of the whole app, wherever the focus is (except while typing). */
const APP_COMMANDS = {
  menu: { keys: { code: 'KeyQ', alt: true }, action: 'The table menu (☰): type to find any command or table' },
  settings: { keys: { code: 'Comma', alt: true }, action: 'Settings' },
  chat: { keys: { code: 'KeyJ', alt: true }, action: 'Open / close the chat' },
} satisfies Record<string, Shortcut>;

export type AppCommand = keyof typeof APP_COMMANDS;

const KEY_NAMES: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', Comma: ',' };

/** "Alt+Shift+P" */
const hintOf = ({ code, ctrl, alt, shift }: Keys): string =>
  [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', KEY_NAMES[code] ?? code.replace(/^(Key|Digit)/, '')].filter(Boolean).join('+');

const matches = (event: KeyLike, { code, ctrl, alt, shift }: Keys): boolean =>
  event.code === code && (event.ctrlKey || event.metaKey) === Boolean(ctrl) && event.altKey === Boolean(alt) && event.shiftKey === Boolean(shift);

const commandIn = <Name extends string>(commands: Record<Name, Shortcut>, event: KeyLike): Name | undefined =>
  (Object.keys(commands) as Name[]).find((name) => matches(event, commands[name].keys));

export const tableCommandOf = (event: KeyLike): TableCommand | undefined => commandIn(TABLE_COMMANDS, event);
export const appCommandOf = (event: KeyLike): AppCommand | undefined => commandIn(APP_COMMANDS, event);

/** The keys of a command, for menus and tooltips. */
export const commandHint = (command: TableCommand | AppCommand): string => hintOf({ ...TABLE_COMMANDS, ...APP_COMMANDS }[command].keys);

/** A command as the help lists it. */
export const commandHelp = (command: TableCommand | AppCommand): { keys: string; action: string } =>
  ({ keys: commandHint(command), action: { ...TABLE_COMMANDS, ...APP_COMMANDS }[command].action });

/** Every command's keys (to check that no two are the same). */
export const allCommandHints = (): string[] =>
  [...Object.keys(TABLE_COMMANDS), ...Object.keys(APP_COMMANDS)].map((command) => commandHint(command as TableCommand | AppCommand));
