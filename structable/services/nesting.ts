/**
 * What may be under what, as the classes say it: two fields of a class's row. Whether a place breaks a rule is decided
 * by `sync_model/src/nesting.rs` (SyncClient.nestingBreach).
 */

/** The classes a class's sub-items may have. */
export const SUB_ITEMS_FIELD = 'allow_sub_items_class_ids';
/** The classes of the items its items may be put under. */
export const PARENTS_FIELD = 'allow_parents_of_class_ids';

export type NestingField = typeof SUB_ITEMS_FIELD | typeof PARENTS_FIELD;

export const NESTING_FIELDS: Record<NestingField, { title: string; description: string }> = {
  [SUB_ITEMS_FIELD]: { title: 'Sub-items may be', description: 'Classes whose items may be under items of this class (their subclasses too). Empty: any.' },
  [PARENTS_FIELD]: { title: 'May be under', description: 'Classes under whose items the items of this class may be (their subclasses too). Empty: any.' },
};

/** By class id: the classes it allows. */
type AllowedClasses = Record<string, string[]>;

export type NestingQuestion = {
  sub_items: AllowedClasses;
  parents: AllowedClasses;
  /** [subclass, superclass]. */
  class_links: [string, string][];
  parent_class_ids: string[];
  child_class_ids: string[];
};

/** The rule a place breaks: whose it is, and what it allows. */
export type NestingBreach = { field: NestingField; of_class_ids: string[]; allowed_class_ids: string[] };
