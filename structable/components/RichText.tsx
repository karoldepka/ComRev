'use client';

import { formatCell } from '../utils/formatting';
import { hasFormatting } from '../utils/richText';
import { looksLikeMarkdown } from '../utils/markdown';
import FormattedText from './FormattedText';
import MarkdownText from './MarkdownText';
import TaggedText from './TaggedText';
import { hasTags } from '../utils/tags';

type Props = {
  text: string;
  formatNumericStrings?: boolean;
  interactive?: boolean;
};

export function hasRichTextMarkup(text: string): boolean {
  return hasFormatting(text) || looksLikeMarkdown(text);
}

export default function RichText({
  text,
  formatNumericStrings,
  interactive = true,
}: Props) {
  if (hasFormatting(text))
    return <FormattedText text={text} interactive={interactive} />;
  if (looksLikeMarkdown(text))
    return <MarkdownText text={text} interactive={interactive} />;
  if (hasTags(text)) return <TaggedText text={text} interactive={interactive} />;
  return formatCell(text, { formatNumericStrings });
}
