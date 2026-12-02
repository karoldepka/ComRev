'use client';

import { canFormat, hasFormatting, sanitizeFormatting } from '../utils/richText';

/** Cell text with its basic formatting (bold, italic, underline…); only those tags ever reach the page. */
export default function FormattedText({ text }: { text: string }) {
  if (!hasFormatting(text) || !canFormat()) return <>{text}</>;
  return <span className="formatted-text" dangerouslySetInnerHTML={{ __html: sanitizeFormatting(text) }} />;
}
