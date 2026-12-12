'use client';

import { useMemo } from 'react';
import { fileUrl, imageLinkPattern } from '../services/fileStore';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$ } from '../services/settings';
import { canFormat } from '../utils/richText';
import { renderMarkdown } from '../utils/markdown';
import { useInlineImageViewer } from './InlineImageViewer';

function plainTextWithImages(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(imageLinkPattern())) {
    const index = match.index ?? 0;
    const [source, alt, id] = match;
    if (index > end) parts.push(text.slice(end, index));
    const src = fileUrl({ id });
    parts.push(
      <a
        key={`image-${index}`}
        className="markdown-image-link"
        href={src}
        target="_blank"
        rel="noopener noreferrer"
      >
        <img className="markdown-image" src={src} alt={alt} loading="lazy" decoding="async" />
      </a>,
    );
    end = index + source.length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

/** Cell text written in Markdown, shown formatted (or as typed, with the "Markdown" setting off). */
export default function MarkdownText({ text }: { text: string }) {
  const { markdown } = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const hasImages = useMemo(() => imageLinkPattern().test(text), [text]);
  const html = useMemo(() => (markdown && canFormat() ? renderMarkdown(text) : null), [markdown, text]);
  const hasRenderedImages = hasImages || Boolean(html?.includes('class="markdown-image"'));
  const imageViewer = useInlineImageViewer(hasRenderedImages);

  if (html === null && !hasImages) return <>{text}</>;
  return (
    <>
      {html !== null ? (
        <span className="markdown-text" onClick={imageViewer.onClick} dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <span className="markdown-text" onClick={imageViewer.onClick}>{plainTextWithImages(text)}</span>
      )}
      {imageViewer.lightbox}
    </>
  );
}
