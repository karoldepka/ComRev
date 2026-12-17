/**
 * Sentences about changes that name nodes ("Move ⟨node⟩ under ⟨node⟩"): the nodes are mentions (by id), shown as
 * links with their class icons and names (`DescribedChange`), or as their names where only text can go.
 */

/** A node as a sentence names it, as it is now: its name as stored (may be formatted), its classes. */
export type NamedNode = { full_name: string; classes: string[] };

export type FindNode = (id: string) => NamedNode | undefined;

const NODE_MARK = '\u0000';
export const nodeMention = (id: string): string => `${NODE_MARK}${id}${NODE_MARK}`;

/** A description as text and node mentions, in order. */
export type DescriptionPart = { text: string } | { nodeId: string };

export function descriptionParts(description: string): DescriptionPart[] {
  return description.split(NODE_MARK)
    .map((piece, index) => (index % 2 === 1 ? { nodeId: piece } : { text: piece }))
    .filter((part) => !('text' in part) || part.text !== '');
}

/** The description as text only, each node as `nameOf` writes it. */
export const descriptionText = (description: string, nameOf: (id: string) => string): string =>
  descriptionParts(description).map((part) => ('text' in part ? part.text : nameOf(part.nodeId))).join('');
