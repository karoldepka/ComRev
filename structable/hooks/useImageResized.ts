import { useEffect, useEffectEvent } from 'react';
import { IMAGE_RESIZED, type ImageResized } from '../utils/imageResizing';

/** Runs `onResized` when a picture shown in a table cell was given another size (not one being edited); false: refused. */
export function useImageResized(onResized: (rowId: string, columnId: string, resized: ImageResized) => boolean): void {
  const run = useEffectEvent(onResized);
  useEffect(() => {
    const listener = (event: Event) => {
      const cell = event.target instanceof Element ? event.target.closest<HTMLElement>('td[data-row][data-col]') : null;
      if (cell && !run(cell.dataset.row ?? '', cell.dataset.col ?? '', (event as CustomEvent<ImageResized>).detail)) event.preventDefault();
    };
    document.addEventListener(IMAGE_RESIZED, listener);
    return () => document.removeEventListener(IMAGE_RESIZED, listener);
  }, []);
}
