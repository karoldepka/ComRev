import { useEffect, useRef } from 'react';
import { fillUrlPreviews } from '../utils/embeddedCells';

/** A ref for rendered cell text (`html`): its page previews get their pictures once shown. */
export function useUrlPreviews(html: string | null) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (ref.current && html?.includes('url-preview-cell')) fillUrlPreviews(ref.current);
  }, [html]);
  return ref;
}
