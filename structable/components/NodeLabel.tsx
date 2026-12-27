'use client';

import type { ReactNode } from 'react';
import type { ClassBadge } from './tree-table/classBadges';
import ClassBadgeIcons from './tree-table/ClassBadgeIcons';
import MatchText from './tree-table/MatchText';
import RichText from './RichText';
import { NO_NAME } from './tree-table/search';

/** Class icons shown before a name; the rest are named in the tooltip. */
export const MAX_BADGES = 2;

type Props = {
  /** The name as plain text. */
  title: string;
  /** The name as stored (may hold formatting or pictures): shown instead of `title` when given. */
  richTitle?: string;
  /** The node's classes (their icons show before the name). */
  badges?: ClassBadge[];
  /** Shown instead of class icons when there are none. */
  fallbackIcon?: ReactNode;
  /** What was searched for: marked in the name, so a search result shows why it was found. */
  needle?: string;
  /** Nothing fits `needle` as typed and this is one of the closest. */
  closest?: boolean;
};

/** "Name (Class, Class)": a node's tooltip, naming every class (only the first icons show). */
export const nodeTooltip = (title: string, badges: ClassBadge[] = []): string => {
  const classNames = badges.map((badge) => badge.name).join(', ');
  return [title || NO_NAME, classNames && `(${classNames})`].filter(Boolean).join(' ');
};

/**
 * A node as it shows everywhere (links, breadcrumbs, pickers, search results): its class icons, then its name
 * on one line. The caller supplies the container (link, button, label).
 */
export default function NodeLabel({ title, richTitle, badges = [], fallbackIcon, needle, closest }: Props) {
  const name = richTitle && !needle
    ? <RichText text={richTitle} interactive={false} />
    : <MatchText text={title || NO_NAME} needle={needle ?? ''} closest={closest} />;
  return (
    <>
      {badges.length > 0
        ? <ClassBadgeIcons badges={badges} maxVisible={MAX_BADGES} />
        : fallbackIcon}
      <span className="item-link-title">{name}</span>
    </>
  );
}
