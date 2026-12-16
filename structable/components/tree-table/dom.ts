/** Body-cell key under a mouse target, or null when drag-select should not apply there. */
export function dragSelectKeyFromTarget(target: EventTarget): string | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target.closest('input, textarea, select, button, a, [contenteditable], [role="textbox"], .resizer')) return null;
  const key = target.closest<HTMLElement>('[data-key]')?.dataset.key;
  return key?.startsWith('cell:') ? key : null;
}
