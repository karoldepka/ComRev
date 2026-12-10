export type CellTarget = { rowId: string; colId: string };

export type ToastMessage = {
  id: string;
  message: string;
  level: 'error' | 'warn' | 'info';
};

// ── API response shapes ────────────────────────────────────────────────────────
// All PKs are client-generated nanoid strings so records can be created offline.

export type RemarkTarget = {
  row_id: string;   // '' = column-header remark
  column_id: string;
};

/** Unified note or comment. kind='note' has no resolve button; kind='comment' does. */
export type ApiRemark = {
  id: string;
  body: string;
  kind: 'note' | 'comment';
  is_private: boolean;
  /** Ids of the users who may read this object (common to all objects). */
  user_ids_can_read: string[];
  resolved_at: string | null;
  targets: RemarkTarget[];
};

export type ApiFlag = {
  id: string;
  key: string;
  color: string;
};

export type ApiTable = {
  id: string;
  title: string;
  tagline: string | null;
  description: string | null;
  /** The classes whose nodes this table (a view) shows; by default the class with the table's id. */
  class_ids?: string[] | null;
  /** View options: `child_class_ids` = classes allowed as children of its nodes (unset: its own classes). */
  view_options?: ViewOptions | null;
};

/** Validation rules of a view (services/validation.ts syntax, e.g. ">0"), by column id and by row id. */
export type ViewRules = {
  column_validations?: Record<string, string>;
  row_validations?: Record<string, string>;
  /** Rules of a row that also hold for every node under it (as properties inherited in an outline). */
  subtree_validations?: Record<string, string>;
};

export type ViewOptions = { child_class_ids?: string[] } & ViewRules;

export type ApiCustomColumn = {
  id: string;
  title: string | null;
  description: string | null;
  expression: string | null;
  position_before: string | null;
  position_after: string | null;
  read_only?: boolean;
  readOnly?: boolean;
  types?: string[];
  data_types?: string[];
  source_path?: string[] | null;
  is_group?: boolean;
  is_frozen?: boolean;
  parent_ids?: string[];
  /** What it sits under in the column tree: its group column, or the class / view it belongs to. */
  tree_parent_id?: string | null;
  /** Reference columns (`types: ['reference']`): table whose row ids the cells hold. */
  ref_table_id?: string | null;
  /** Reference columns: only rows of these classes (or their subclasses) can be picked; empty = any row. */
  ref_class_ids?: string[] | null;
  /** Backward compatibility for older API responses. Prefer read_only. */
  is_editable?: boolean;
};

export type ApiHiddenRow = {
  id: string;
  row_id: string;
};

export type RowClass = {
  id: string;
  table_id: string;
  name: string;
  color: string | null;
};

export type ApiHiddenColumn = {
  id: string;
  column_id: string;
};

export type DataRow = Record<string, unknown>;

export type PagedResponse = {
  data: DataRow[];
  total: number;
  page: number;
  per_page: number;
  /** Non-empty when stores have conflicting data or a fan-out write partially failed. */
  errors?: string[];
};
