'use client';

import { useMemo } from 'react';
import { canFormat, hasFormatting, sanitizeFormattingWithImages } from '../utils/richText';
import { imageLinkPattern } from '../services/fileStore';
import { useInlineImageViewer } from './InlineImageViewer';
import { useUrlPreviews } from '../hooks/useUrlPreviews';
import { openClickedBoard } from '../utils/boardCellElements';

/** Cell text with its basic formatting (bold, italic, underline…); only those tags ever reach the page. */
export default function FormattedText({ text, interactive = true }: { text: string; interactive?: boolean }) {
  const formatted = hasFormatting(text) && canFormat();
  const hasImages = formatted && imageLinkPattern().test(text);
  const html = useMemo(() => formatted ? sanitizeFormattingWithImages(text, interactive) : null, [formatted, text, interactive]);
  const imageViewer = useInlineImageViewer(interactive && hasImages);
  const previews = useUrlPreviews(html);
  if (html === null) return <>{text}</>;
  return (
    <>
      <span
        ref={previews.ref}
        className="formatted-text"
        onClick={interactive ? (event) => { if (!openClickedBoard(event.target, event.currentTarget)) imageViewer.onClick(event); } : undefined}
        dangerouslySetInnerHTML={previews.innerHtml}
      />
      {imageViewer.lightbox}
    </>
  );
}
