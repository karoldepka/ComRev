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

/** Room kept between a floating editor and the edges of what the user can see. */
const FLOAT_MARGIN = 8;
/** A floating editor is at least this wide (when the screen allows): a narrow column still gets room to type. */
const FLOAT_MIN_WIDTH = 260;

export type Box = { top: number; left: number; width: number; height: number };
/** What the user can see, in the coordinates of `position: fixed`: below the top, above the keyboard and bottom bars. */
export type VisibleArea = { top: number; bottom: number; width: number };
export type FloatingPlace = { top: number; left: number; width: number; maxHeight: number };

/**
 * Where an editor floating over everything goes: over its cell, as wide as the cell (at least FLOAT_MIN_WIDTH, at
 * most the screen), moved only as far as needed to be wholly in sight (a cell under a toolbar or the keyboard).
 */
export function floatingPlace(cell: Box, editorHeight: number, area: VisibleArea): FloatingPlace {
  const width = Math.max(0, Math.min(area.width - 2 * FLOAT_MARGIN, Math.max(cell.width, FLOAT_MIN_WIDTH)));
  const left = Math.max(FLOAT_MARGIN, Math.min(cell.left, area.width - FLOAT_MARGIN - width));
  const maxHeight = Math.max(0, area.bottom - area.top - 2 * FLOAT_MARGIN);
  const height = Math.min(editorHeight, maxHeight);
  const top = Math.max(area.top + FLOAT_MARGIN, Math.min(cell.top, area.bottom - FLOAT_MARGIN - height));
  return { top, left, width, maxHeight };
}

/** The part of the screen a floating editor may use: the visible viewport above the outliner toolbar (when shown). */
function visibleArea(): VisibleArea {
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  let bottom = top + (viewport?.height ?? window.innerHeight);
  const bar = document.querySelector('.outliner-toolbar')?.getBoundingClientRect();
  if (bar && bar.height > 0 && bar.top > top) bottom = Math.min(bottom, bar.top);
  return { top, bottom, width: viewport?.width ?? window.innerWidth };
}

/**
 * Keeps a floating cell editor (rendered on <body>, above every toolbar) over its cell while it is open: as the table
 * scrolls, the window resizes or the on-screen keyboard opens. `cellOf` finds the cell again (re-renders replace it).
 */
export function floatOverCell(editor: HTMLElement, cellOf: () => HTMLElement | null): void {
  let frame = 0;
  const place = () => {
    frame = 0;
    if (!editor.isConnected) return stop();
    const cell = cellOf()?.getBoundingClientRect();
    if (!cell) return;
    const spot = floatingPlace(cell, editor.getBoundingClientRect().height, visibleArea());
    editor.style.top = `${spot.top}px`;
    editor.style.left = `${spot.left}px`;
    editor.style.width = `${spot.width}px`;
    editor.style.maxHeight = `${spot.maxHeight}px`;
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
  const resized = new ResizeObserver(schedule);
  const viewport = window.visualViewport;
  function stop() {
    resized.disconnect();
    window.removeEventListener('scroll', schedule, true);
    window.removeEventListener('resize', schedule);
    viewport?.removeEventListener('resize', schedule);
    viewport?.removeEventListener('scroll', schedule);
  }
  resized.observe(editor);
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  place();
}
