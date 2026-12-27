import { ACCESS_LEVELS, whyNotAllowed, type Access, type AccessLevel } from '../services/access';

/** What someone who may not edit can do, in a word or two. */
const LIMITED: Partial<Record<NonNullable<Access>, string>> = { view: 'View only', comment: 'View and comment', note: 'View and add notes' };

/**
 * The marks next to a table's or board's name (docs/auth.md, "Public is marked"): a globe when anyone with the
 * link may open it — so everyone who can edit it sees that it is public — and, for a reader who may not edit,
 * what they may do instead.
 */
export function accessMark(mine: Access, everyones: Access): { publicLevel?: AccessLevel; limited?: string; limitedTitle?: string } {
  const publicLevel = ACCESS_LEVELS.find((level) => level === everyones);
  const limited = (mine && LIMITED[mine]) || undefined;
  return { publicLevel, limited, limitedTitle: limited ? whyNotAllowed(mine, 'edit') ?? undefined : undefined };
}
