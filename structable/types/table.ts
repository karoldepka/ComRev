/** A cell; `quote`: the chunk of its text meant (a remark on it), unset = the whole cell. */
export type CellTarget = { rowId: string; colId: string; quote?: string };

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
  /** The table (view) the remark is made in, whose sharing decides who may add it (sent, not stored). */
  table_id?: string;
  /** The chunk of the cell's text the remark is about ('' or unset = the whole cell). */
  quote?: string;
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

export type ViewOptions = {
  child_class_ids?: string[];
  /** Summaries over the view's rows (shown above the table), by summary id: their formulas. */
  summaries?: Record<string, string>;
  /** Optional titles of the summaries (by summary id), shown instead of their formulas. */
  summary_titles?: Record<string, string>;
  /** Pivot tables over the view's rows, by pivot id: their setups (see services/pivot.ts). */
  pivots?: Record<string, string>;
  /** Colors of a column's cells by their values, by column id: its rules as JSON (see services/viewColors.ts). */
  column_colors?: Record<string, string>;
  /** How a column's numbers are shown, by column id: its format as JSON (see services/viewFormats.ts). */
  column_formats?: Record<string, string>;
} & ViewRules;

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
  /** Every class / view it belongs to: an item has the attribute when its class is, or inherits from, one of them. */
  owner_ids?: string[];
  /** How far the view's class is from the column's: 0 its own, N > 0 a superclass N levels up, -N a subclass N levels down. */
  class_distance?: number;
  /** Reference columns (`types: ['reference']`): table whose row ids the cells hold. */
  ref_table_id?: string | null;
  /** Reference columns: only rows of these classes (or their subclasses) can be picked; empty = any row. */
  ref_class_ids?: string[] | null;
  /** Every node with this attribute should have a value in it: an empty cell is marked, the Add dialog asks for it. */
  required?: boolean;
  /** Backward compatibility for older API responses. Prefer read_only. */
  is_editable?: boolean;
};

/** The node scope holding columns: a column is a node, its settings are its cells (docs/columns-as-nodes.md). */
export const COLUMNS_SCOPE = 'columns';

/** A column's settings written as its cells (scope `columns`), and the column field each one shows as. */
export const COLUMN_SETTING_FIELDS = {
  full_name: 'title',
  description: 'description',
  expression: 'expression',
  types: 'types',
  data_types: 'data_types',
  source_path: 'source_path',
  is_group: 'is_group',
  required: 'required',
  ref_class_ids: 'ref_class_ids',
} as const satisfies Record<string, keyof ApiCustomColumn>;
export type ColumnSetting = keyof typeof COLUMN_SETTING_FIELDS;

/** A setting's value as it is stored: a blank name / text, or an empty source path, is none (null). */
export function columnSettingValue(setting: ColumnSetting, value: unknown): unknown {
  if (setting === 'full_name' || setting === 'description' || setting === 'expression') {
    return typeof value === 'string' ? value.trim() || null : null;
  }
  if (setting === 'source_path') return Array.isArray(value) && value.length > 0 ? value : null;
  if (setting === 'required') return value === true;
  return value;
}

/** Column `column` with setting `setting` set to `value`, as the server will show it. */
export function withColumnSetting(column: ApiCustomColumn, setting: ColumnSetting, value: unknown): ApiCustomColumn {
  return { ...column, [COLUMN_SETTING_FIELDS[setting]]: columnSettingValue(setting, value) };
}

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

/** The columns with `columnId` given to class `classId` (or, with `given` false, taken from it again). */
export function withColumnOwner(columns: ApiCustomColumn[], columnId: string, classId: string, given = true): ApiCustomColumn[] {
  return columns.map((column) => {
    if (column.id !== columnId) return column;
    const others = (column.owner_ids ?? []).filter((id) => id !== classId);
    return { ...column, owner_ids: given ? [...others, classId] : others };
  });
}
