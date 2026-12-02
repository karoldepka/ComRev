/**
 * Puts a cell editor over its cell so its text sits exactly where the cell's text was: same left edge (after the
 * node's indent and class icon in the tree column), same vertical middle (cells center their content), the
 * editor's border drawn around it. One placement for every column; it grows downward as lines are typed.
 */
export function placeCellEditor(editor: HTMLElement, td: HTMLElement): void {
  const cell = getComputedStyle(td);
  const border = parseFloat(getComputedStyle(editor).borderTopWidth) || 0;
  const treeText = editor.closest('.tree-cell-content');
  const textLeft = treeText
    ? treeText.getBoundingClientRect().left - td.getBoundingClientRect().left
    : parseFloat(cell.paddingLeft);

  editor.style.height = `${td.offsetHeight}px`;
  editor.style.left = treeText ? `${textLeft - border}px` : '0px';
  editor.style.paddingLeft = treeText ? '0px' : `${Math.max(0, textLeft - border)}px`;
  editor.style.paddingRight = `${Math.max(0, parseFloat(cell.paddingRight) - border)}px`;

  editor.style.paddingTop = '0px';
  editor.style.paddingBottom = '0px';
  const range = document.createRange();
  range.selectNodeContents(editor);
  const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 20;
  const textHeight = range.getBoundingClientRect().height || lineHeight;
  const centered = (td.offsetHeight - 2 * border - textHeight) / 2;
  editor.style.paddingTop = `${Math.max(0, Math.max(parseFloat(cell.paddingTop) - border, centered))}px`;
}
