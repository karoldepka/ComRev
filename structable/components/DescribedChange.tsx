'use client';

import { descriptionParts, type FindNode } from '../services/nodeMentions';
import { plainText } from '../utils/richText';
import ItemLink from './ItemLink';
import type { ClassBadge } from './tree-table/classBadges';

type Props = {
  /** A sentence with node mentions (see nodeMentions.ts). */
  description: string;
  findNode: FindNode;
  /** Table of the nodes it names. */
  tableId: string;
  /** Class icons of a node with these classes. */
  badgesFor: (classIds: string[]) => ClassBadge[];
  className?: string;
  /** A node's link was followed (e.g. to close what it is in). */
  onNavigate?: () => void;
};

/** A change in words (History, the sync panel), each node it names shown as everywhere: class icons, name, a link to it. */
export default function DescribedChange({ description, findNode, tableId, badgesFor, className, onNavigate }: Props) {
  return (
    <span className={className}>
      {descriptionParts(description).map((part, index) => {
        if ('text' in part) return <span key={index}>{part.text}</span>;
        const node = findNode(part.nodeId);
        return (
          <ItemLink
            key={index}
            tableId={tableId}
            rowId={part.nodeId}
            title={(node && plainText(node.full_name).trim()) || 'a node'}
            richTitle={node?.full_name}
            badges={badgesFor(node?.classes ?? [])}
            onNavigate={onNavigate}
          />
        );
      })}
    </span>
  );
}
