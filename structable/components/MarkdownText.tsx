'use client';

import { useMemo } from 'react';
import { imageLinkPattern } from '../services/fileStore';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$ } from '../services/settings';
import { canFormat } from '../utils/richText';
import { renderMarkdown } from '../utils/markdown';
import { useInlineImageViewer } from './InlineImageViewer';
import { imageNameAndWidth } from '../utils/imageSize';
import MediaPreview from './MediaPreview';
import { useUrlPreviews } from '../hooks/useUrlPreviews';

function plainTextWithImages(text: string, interactive: boolean): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(imageLinkPattern())) {
    const index = match.index ?? 0;
    const [source, written, id] = match;
    const { name, width } = imageNameAndWidth(written);
    if (index > end) parts.push(text.slice(end, index));
    parts.push(
      <MediaPreview key={`image-${index}`} file={{ id, name, mime_type: 'image/*' }} width={width} resizable interactive={interactive} />,
    );
    end = index + source.length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

/** Cell text written in Markdown, shown formatted (or as typed, with the "Markdown" setting off). */
export default function MarkdownText({ text, interactive = true }: { text: string; interactive?: boolean }) {
  const { markdown } = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const hasImages = useMemo(() => imageLinkPattern().test(text), [text]);
  const html = useMemo(() => (markdown && canFormat() ? renderMarkdown(text, { interactive }) : null), [markdown, text, interactive]);
  const hasRenderedImages = hasImages || Boolean(html?.includes('media-preview-image'));
  const imageViewer = useInlineImageViewer(interactive && hasRenderedImages);
  const previews = useUrlPreviews(html);

  if (html === null && !hasImages) return <>{text}</>;
  return (
    <>
      {html !== null ? (
        <span ref={previews.ref} className="markdown-text" onClick={interactive ? imageViewer.onClick : undefined} dangerouslySetInnerHTML={previews.innerHtml} />
      ) : (
        <span className="markdown-text" onClick={interactive ? imageViewer.onClick : undefined}>{plainTextWithImages(text, interactive)}</span>
      )}
      {imageViewer.lightbox}
    </>
  );
}
