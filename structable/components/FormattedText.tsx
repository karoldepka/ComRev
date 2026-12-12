'use client';

import { useMemo } from 'react';
import { canFormat, hasFormatting, sanitizeFormattingWithImages } from '../utils/richText';
import { imageLinkPattern } from '../services/fileStore';
import { useInlineImageViewer } from './InlineImageViewer';

/** Cell text with its basic formatting (bold, italic, underline…); only those tags ever reach the page. */
export default function FormattedText({ text }: { text: string }) {
  const formatted = hasFormatting(text) && canFormat();
  const hasImages = formatted && imageLinkPattern().test(text);
  const html = useMemo(() => formatted ? sanitizeFormattingWithImages(text) : null, [formatted, text]);
  const imageViewer = useInlineImageViewer(hasImages);
  if (html === null) return <>{text}</>;
  return (
    <>
      <span className="formatted-text" onClick={imageViewer.onClick} dangerouslySetInnerHTML={{ __html: html }} />
      {imageViewer.lightbox}
    </>
  );
}
