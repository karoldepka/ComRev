/**
 * Attributes and classes defined in code rather than in the UI.
 *
 * Attributes stand on their own (like Structable columns, which are global by id): any class can
 * use any attribute, and a table can have attributes no class mentions. A class lists the
 * attributes it uses and inherits those of any number of superclasses.
 *
 * `npm run classes:sync` (and the CV import) upserts the classes into the `classes` table with
 * their superclasses; the UI keeps what comes from here read-only (see isSetInCode).
 *
 * Kept free of imports so Node scripts can load this file via type stripping.
 */

export type AttributeType = 'text' | 'integer' | 'boolean' | 'reference';

export type Attribute = {
  /** Column id in tables that have this attribute. */
  id: string;
  title: string;
  description?: string;
  type: AttributeType;
  /** For 'reference': the table whose rows are referenced. */
  refTableId?: string;
  /** For 'reference': holds a list of row ids instead of one. */
  multiple?: boolean;
};

export type HardcodedClass = {
  id: string;
  name: string;
  color: string;
  /** Emoji shown on the handle of nodes of this class (synced into the class row's `icon` cell). */
  icon: string;
  superclassIds: string[];
  /** Attributes the class uses directly; inherited ones come from superclasses (see classAttributes). */
  attributeIds: string[];
};

/** The table whose rows are the classes (hardcoded ones included). */
export const CLASSES_TABLE_ID = 'classes';

/** Column of the classes table holding a class's icon (an emoji; subclasses without one inherit it). */
export const CLASS_ICON_COLUMN_ID = 'icon';

export const CV_TECHNOLOGIES_TABLE_ID = 'cv_technologies';

const SKILL_LEVELS = 'beginner / intermediate / advanced / expert';

export const HARDCODED_ATTRIBUTES: readonly Attribute[] = [
  { id: 'description', title: 'Description', type: 'text', description: 'Hashtags like #Rust become topic links on the website.' },
  { id: 'time_start', title: 'Start', type: 'text', description: 'e.g. "September 2023" or 2019' },
  { id: 'time_end', title: 'End', type: 'text', description: 'Empty = ongoing' },
  { id: 'locations', title: 'Locations', type: 'text' },
  { id: 'flags', title: 'Flags', type: 'text', description: 'Space-separated country codes, e.g. "es uk us"' },
  { id: 'logo_file_name', title: 'Logo file', type: 'text', description: 'Path under the website\'s logos folder' },
  { id: 'level_have', title: 'Level', type: 'text', description: SKILL_LEVELS },
  { id: 'level_want', title: 'Aimed level', type: 'text', description: SKILL_LEVELS },
  { id: 'linkedin_recommendations', title: 'LinkedIn recommendations', type: 'integer' },
  { id: 'roles', title: 'Roles', type: 'text' },
  { id: 'technologies', title: 'Technologies', type: 'reference', refTableId: CV_TECHNOLOGIES_TABLE_ID, multiple: true },
  { id: 'show_icons', title: 'Show skill icons', type: 'boolean', description: 'Empty = shown' },
  { id: 'experience_group', title: 'Experience group', type: 'text', description: 'e.g. "Main Experience"' },
];

export const HARDCODED_CLASSES: readonly HardcodedClass[] = [
  // ── Mixins: small reusable attribute sets ─────────────────────────────────
  { id: 'described', name: 'Described', color: '#94a3b8', icon: '📝', superclassIds: [], attributeIds: ['description'] },
  { id: 'dated', name: 'Dated', color: '#94a3b8', icon: '📅', superclassIds: [], attributeIds: ['time_start', 'time_end'] },
  { id: 'located', name: 'Located', color: '#94a3b8', icon: '📍', superclassIds: [], attributeIds: ['locations', 'flags'] },
  { id: 'branded', name: 'Branded', color: '#94a3b8', icon: '🏷️', superclassIds: [], attributeIds: ['logo_file_name'] },
  { id: 'skill', name: 'Skill', color: '#94a3b8', icon: '🎯', superclassIds: [], attributeIds: ['level_have', 'level_want'] },

  // ── CV ────────────────────────────────────────────────────────────────────
  {
    id: 'organization',
    name: 'Organization',
    color: '#f97316',
    icon: '🏢',
    superclassIds: ['described', 'dated', 'located', 'branded'],
    attributeIds: ['linkedin_recommendations'],
  },
  { id: 'project', name: 'Project', color: '#0ea5e9', icon: '📁', superclassIds: ['described'], attributeIds: ['roles', 'technologies', 'show_icons'] },
  { id: 'technology', name: 'Technology', color: '#22c55e', icon: '🛠️', superclassIds: ['skill'], attributeIds: ['experience_group'] },

  // ── Work tracking ─────────────────────────────────────────────────────────
  /** Where a task stands (its nodes, e.g. "Blocked", "Ready to test", live in the `task_status` table). */
  { id: 'task_status', name: 'Task status', color: '#8b5cf6', icon: '🚦', superclassIds: ['described'], attributeIds: [] },
];

const ATTRIBUTES_BY_ID = new Map(HARDCODED_ATTRIBUTES.map((attribute) => [attribute.id, attribute]));
const CLASSES_BY_ID = new Map(HARDCODED_CLASSES.map((hardcodedClass) => [hardcodedClass.id, hardcodedClass]));

// Fail at load, not with silently missing columns later.
for (const { id, superclassIds, attributeIds } of HARDCODED_CLASSES) {
  const unknown = [
    ...attributeIds.filter((attributeId) => !ATTRIBUTES_BY_ID.has(attributeId)).map((attributeId) => `attribute ${attributeId}`),
    ...superclassIds.filter((superclassId) => !CLASSES_BY_ID.has(superclassId)).map((superclassId) => `superclass ${superclassId}`),
  ];
  if (unknown.length > 0) throw new Error(`Hardcoded class ${id} refers to unknown ${unknown.join(', ')}`);
}

export const HARDCODED_CLASS_IDS: ReadonlySet<string> = new Set(CLASSES_BY_ID.keys());

/** What `classes:sync` writes into a hardcoded class's row; its other cells (a user's own columns) are the user's. */
const FIELDS_SET_IN_CODE: ReadonlySet<string> = new Set(['full_name', 'color', 'superclasses', CLASS_ICON_COLUMN_ID]);

/** Whether a cell of the classes table is written by `classes:sync`, which would overwrite an edit made in the UI. */
export const isSetInCode = (classId: string, columnId: string): boolean =>
  HARDCODED_CLASS_IDS.has(classId) && FIELDS_SET_IN_CODE.has(columnId);

export function hardcodedAttribute(attributeId: string): Attribute | undefined {
  return ATTRIBUTES_BY_ID.get(attributeId);
}

/** The class followed by its superclasses, depth-first, left to right, each once (cycle-safe). */
export function classLineage(classId: string): HardcodedClass[] {
  const lineage: HardcodedClass[] = [];
  const visit = (id: string) => {
    const hardcodedClass = CLASSES_BY_ID.get(id);
    if (!hardcodedClass || lineage.includes(hardcodedClass)) return;
    lineage.push(hardcodedClass);
    hardcodedClass.superclassIds.forEach(visit);
  };
  visit(classId);
  return lineage;
}

/** Inherited then direct attributes (superclasses first, so they read naturally as columns), each once. */
export function classAttributes(classId: string): Attribute[] {
  const attributeIds: string[] = [];
  const visited = new Set<string>();
  const visit = (id: string) => {
    const hardcodedClass = CLASSES_BY_ID.get(id);
    if (!hardcodedClass || visited.has(id)) return;
    visited.add(id);
    hardcodedClass.superclassIds.forEach(visit);
    hardcodedClass.attributeIds.forEach((attributeId) => {
      if (!attributeIds.includes(attributeId)) attributeIds.push(attributeId);
    });
  };
  visit(classId);
  return attributeIds.map((attributeId) => ATTRIBUTES_BY_ID.get(attributeId)!);
}
