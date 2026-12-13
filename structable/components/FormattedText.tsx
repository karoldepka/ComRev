'use client';

import { useMemo } from 'react';
import { canFormat, hasFormatting, sanitizeFormattingWithImages } from '../utils/richText';
import { imageLinkPattern } from '../services/fileStore';
import { useInlineImageViewer } from './InlineImageViewer';
import { useUrlPreviews } from '../hooks/useUrlPreviews';

/** Cell text with its basic formatting (bold, italic, underline…); only those tags ever reach the page. */
export default function FormattedText({ text, interactive = true }: { text: string; interactive?: boolean }) {
  const formatted = hasFormatting(text) && canFormat();
  const hasImages = formatted && imageLinkPattern().test(text);
  const html = useMemo(() => formatted ? sanitizeFormattingWithImages(text, interactive) : null, [formatted, text, interactive]);
  const imageViewer = useInlineImageViewer(interactive && hasImages);
  const previewsRef = useUrlPreviews(html);
  if (html === null) return <>{text}</>;
  return (
    <>
      <span ref={previewsRef} className="formatted-text" onClick={interactive ? imageViewer.onClick : undefined} dangerouslySetInnerHTML={{ __html: html }} />
      {imageViewer.lightbox}
    </>
  );
}
