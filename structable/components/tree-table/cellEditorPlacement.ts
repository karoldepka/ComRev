/**
 * Puts a cell editor over its cell so its text sits exactly where the cell's text was: same left edge (after the
 * node's indent and class icon in the tree column), same vertical middle (cells center their content), the
 * editor's border drawn around it. One placement for every column. It is taller than the cell (room for
 * EDITOR_MIN_LINES lines, reaching down over the rows below) and grows as lines are typed (CSS caps it).
 */
export function placeCellEditor(editor: HTMLElement, td: HTMLElement): void {
  const cell = getComputedStyle(td);
  const border = parseFloat(getComputedStyle(editor).borderTopWidth) || 0;
  const treeText = editor.closest('.tree-cell-content');
  const textLeft = treeText
    ? treeText.getBoundingClientRect().left - td.getBoundingClientRect().left
    : parseFloat(cell.paddingLeft);

  editor.style.height = '';
  if (treeText) {
    // Room between the text and the border (0.5rem): the editor reaches left into the gap after the class icon
    // as far as it can, so the text moves right only by what doesn't fit there.
    const padding = 0.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
    const reach = Math.min(padding, Math.max(0, gapBefore(treeText) - border - ICON_CLEARANCE));
    editor.style.left = `${textLeft - border - reach}px`;
    editor.style.paddingLeft = `${padding}px`;
  } else {
    editor.style.left = '0px';
    editor.style.paddingLeft = `${Math.max(0, textLeft - border)}px`;
  }
  editor.style.paddingRight = `${Math.max(0, parseFloat(cell.paddingRight) - border)}px`;

  editor.style.paddingTop = '0px';
  editor.style.paddingBottom = '0px';
  const range = document.createRange();
  range.selectNodeContents(editor);
  const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 20;
  const textHeight = range.getBoundingClientRect().height || lineHeight;
  const centered = (td.offsetHeight - 2 * border - textHeight) / 2;
  const paddingTop = Math.max(0, Math.max(parseFloat(cell.paddingTop) - border, centered));
  editor.style.paddingTop = `${paddingTop}px`;
  editor.style.paddingBottom = `${paddingTop}px`;
  editor.style.minHeight = `${Math.max(td.offsetHeight, 2 * (border + paddingTop) + EDITOR_MIN_LINES * lineHeight)}px`;
}

/** Lines of text the cell editor has room for before it grows. */
const EDITOR_MIN_LINES = 4;

/** Space kept between the editor's border and the class icon (or toggle) before the node's text. */
const ICON_CLEARANCE = 2;

/** Free space between the tree cell's text and whatever is drawn just before it (its full width if nothing). */
function gapBefore(treeText: Element): number {
  const before = treeText.previousElementSibling;
  const left = treeText.getBoundingClientRect().left;
  return before ? left - before.getBoundingClientRect().right : left - (treeText.parentElement?.getBoundingClientRect().left ?? left);
}
