/**
 * The styles of text inside a cell (positive, fancy, warning, negative): stored as <span class="text-…">, drawn
 * by app/globals.css in colours worked out from the theme (services/themeColors.ts).
 */
export type TextStyle = 'positive' | 'fancy' | 'warning' | 'negative';

type TextStyleSpec = {
  name: TextStyle;
  label: string;
  className: string;
  /** The key of its shortcut: Ctrl+Shift+<digit>. */
  digit: string;
  /**
   * The colour the editor marks it with (the browser's own command, so it toggles and undoes like bold). Only a
   * marker: CSS draws the themed colour over it, and only exactly this colour is read as the style.
   */
  editorColor: string;
  /** The same colour as the browser writes it for text typed after switching at a caret: <font color="#…">. */
  typedColor: string;
};

export const TEXT_STYLES: readonly TextStyleSpec[] = [
  { name: 'positive', label: 'Positive', className: 'text-positive', digit: '1', editorColor: 'rgb(22, 163, 75)', typedColor: '#16a34b' },
  { name: 'fancy', label: 'Fancy', className: 'text-fancy', digit: '2', editorColor: 'rgb(147, 51, 235)', typedColor: '#9333eb' },
  { name: 'warning', label: 'Warning', className: 'text-warning', digit: '3', editorColor: 'rgb(202, 138, 5)', typedColor: '#ca8a05' },
  { name: 'negative', label: 'Negative', className: 'text-negative', digit: '4', editorColor: 'rgb(220, 38, 39)', typedColor: '#dc2627' },
];

export const textStyleShortcut = (style: TextStyleSpec): string => `Ctrl+Shift+${style.digit}`;

/** An opening tag of a style, as stored. */
export const STYLE_TAG = `<span class="(?:${TEXT_STYLES.map((style) => style.className).join('|')})">`;

const styleOfClass = (element: Element): TextStyleSpec | undefined =>
  TEXT_STYLES.find((style) => element.classList.contains(style.className));

/** The elements the editor may have coloured. */
export const COLORED = '[style], font[color]';

const ownColor = (element: HTMLElement): string => element.style.color || (element.tagName === 'FONT' ? element.getAttribute('color') ?? '' : '');

const styleOfColor = (element: HTMLElement): TextStyleSpec | undefined => {
  const color = ownColor(element);
  return TEXT_STYLES.find((style) => style.editorColor === color || style.typedColor === color);
};

/** Keeps the spans of a style (with only its class); any other span leaves its words, any other class goes. */
export function keepOnlyTextStyles(content: ParentNode): void {
  content.querySelectorAll('[class], span').forEach((element) => {
    const style = element.tagName === 'SPAN' ? styleOfClass(element) : undefined;
    if (style) element.className = style.className;
    else if (element.tagName === 'SPAN') element.replaceWith(...element.childNodes);
    else element.removeAttribute('class');
  });
}

/** What `element` (marked by the editor) is stored as; undefined: no style. */
export function storedStyleElement(element: HTMLElement): HTMLElement | undefined {
  const style = styleOfColor(element);
  if (!style) return undefined;
  const stored = document.createElement('span');
  stored.className = style.className;
  return stored;
}

/** Stored styles as the editor's markers (so the browser's command can toggle them off). */
export function styleClassesToMarkers(editor: HTMLElement): void {
  TEXT_STYLES.forEach((style) => editor.querySelectorAll<HTMLElement>(`span.${style.className}`).forEach((element) => {
    element.removeAttribute('class');
    element.style.color = style.editorColor;
  }));
}

/** The style `node` is in, inside its editor: that of the innermost element with a colour of its own. */
function styleAround(node: Node): TextStyle | undefined {
  for (let element = node instanceof HTMLElement ? node : node.parentElement; element; element = element.parentElement) {
    if (element.contentEditable === 'true') return undefined;
    if (ownColor(element)) return styleOfColor(element)?.name;
    const stored = styleOfClass(element);
    if (stored) return stored.name;
  }
  return undefined;
}

/** The style of all the selected text (at a caret: of what is typed next); undefined: none, or several. */
export function selectedTextStyle(): TextStyle | undefined {
  const texts = selectedTexts();
  if (texts.length === 0) return TEXT_STYLES.find((style) => document.queryCommandValue('foreColor') === style.editorColor)?.name;
  const style = styleAround(texts[0]);
  return texts.every((text) => styleAround(text) === style) ? style : undefined;
}

const editorTextColor = (): string => getComputedStyle(document.activeElement ?? document.body).color;

/** Puts the style on the selection in the focused cell editor, or takes it off. Undoable like typing. */
export function toggleTextStyle(name: TextStyle): void {
  const style = TEXT_STYLES.find((spec) => spec.name === name);
  if (!style) return;
  // Off is the editor's own text colour: not a style's, so it is stored as plain text.
  const color = selectedTextStyle() === name ? editorTextColor() : style.editorColor;
  document.execCommand('styleWithCSS', false, 'true');
  document.execCommand('foreColor', false, color);
  document.execCommand('styleWithCSS', false, 'false');
}

/** The pieces of text in the selection (none at a caret). */
export function selectedTexts(): Text[] {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return [];
  const range = selection.getRangeAt(0);
  if (range.collapsed) return [];
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const selected: Text[] = [];
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
    if (!(node instanceof Text) || !range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (end > start) selected.push(node);
  }
  return selected;
}
