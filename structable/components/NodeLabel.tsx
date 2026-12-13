'use client';

import type { ReactNode } from 'react';
import type { ClassBadge } from './tree-table/classBadges';
import ClassBadgeIcon from './tree-table/ClassBadgeIcon';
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
  /** Marks this (lower case) in the name, so a search result shows why it matched. */
  needle?: string;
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
export default function NodeLabel({ title, richTitle, badges = [], fallbackIcon, needle }: Props) {
  const name = richTitle && !needle
    ? <RichText text={richTitle} interactive={false} />
    : <MatchText text={title || NO_NAME} needle={needle ?? ''} />;
  return (
    <>
      {badges.length > 0
        ? badges.slice(0, MAX_BADGES).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)
        : fallbackIcon}
      <span className="item-link-title">{name}</span>
    </>
  );
}
