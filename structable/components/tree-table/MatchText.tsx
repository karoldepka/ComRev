import React, { Fragment } from 'react';

/** `text` with every occurrence of `needle` (lower case; case ignored) marked, so a result shows why it matched. */
export default function MatchText({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>;
  const lower = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
    if (at > from) parts.push(<Fragment key={`text-${from}`}>{text.slice(from, at)}</Fragment>);
    parts.push(<mark key={`match-${at}`} className="search-match">{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  if (from < text.length) parts.push(<Fragment key={`text-${from}`}>{text.slice(from)}</Fragment>);
  return <>{parts}</>;
}
