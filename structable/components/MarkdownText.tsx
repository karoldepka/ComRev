'use client';

import { useMemo } from 'react';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$ } from '../services/settings';
import { canFormat } from '../utils/richText';
import { renderMarkdown } from '../utils/markdown';

/** Cell text written in Markdown, shown formatted (or as typed, with the "Markdown" setting off). */
export default function MarkdownText({ text }: { text: string }) {
  const { markdown } = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const html = useMemo(() => (markdown && canFormat() ? renderMarkdown(text) : null), [markdown, text]);
  if (html === null) return <>{text}</>;
  return <span className="markdown-text" dangerouslySetInnerHTML={{ __html: html }} />;
}
