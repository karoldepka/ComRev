import { useEffect, useMemo, useRef } from 'react';
import { fillUrlPreviews } from '../utils/embeddedCells';
import { fillBoardPictures } from '../utils/boardCellElements';

/**
 * Rendered cell text (`html`) whose page previews get their pictures and titles once shown (drawings their pictures): a ref for its element
 * and its `dangerouslySetInnerHTML`. The latter stays the same object while `html` does: React 19 rewrites the
 * element's HTML whenever that object changes, which would wipe the filled-in previews on every render.
 */
export function useUrlPreviews(html: string | null) {
  const ref = useRef<HTMLSpanElement>(null);
  const innerHtml = useMemo(() => ({ __html: html ?? '' }), [html]);
  useEffect(() => {
    if (ref.current && html?.includes('url-preview-cell')) fillUrlPreviews(ref.current);
    if (ref.current && html?.includes('board-cell')) fillBoardPictures(ref.current);
  }, [html]);
  return { ref, innerHtml };
}
