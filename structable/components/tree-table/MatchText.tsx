import React, { Fragment } from 'react';
import { matchRanges } from '../../utils/listSearch';

type Props = {
  text: string;
  /** What was typed in the search. */
  needle: string;
  /** Nothing fits as typed and this is one of the closest: the words taken for the typed ones are marked. */
  closest?: boolean;
};

/** `text` with what was searched for marked, so a result shows why it was found. */
export default function MatchText({ text, needle, closest }: Props) {
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const match of matchRanges(text, needle, closest)) {
    if (match.from > from) parts.push(<Fragment key={`text-${from}`}>{text.slice(from, match.from)}</Fragment>);
    parts.push(<mark key={`match-${match.from}`} className="search-match">{text.slice(match.from, match.to)}</mark>);
    from = match.to;
  }
  if (from < text.length) parts.push(<Fragment key={`text-${from}`}>{text.slice(from)}</Fragment>);
  return <>{parts}</>;
}
