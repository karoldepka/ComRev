/**
 * Classes defined in code rather than in the Classes table UI. `npm run classes:sync` (and the
 * CV import) upserts them into the `classes` table with their superclasses; the UI keeps those
 * rows read-only. A class inherits the attributes of any number of superclasses.
 *
 * Kept free of imports so Node scripts can load this file via type stripping.
 */

export type AttributeType = 'text' | 'integer' | 'boolean' | 'reference';

export type ClassAttribute = {
  /** Column id in tables holding instances of the class. */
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
  superclassIds: string[];
  /** Own attributes; inherited ones come from superclasses (see classAttributes). */
  attributes: ClassAttribute[];
};

/** The table whose rows are the classes (hardcoded ones included). */
export const CLASSES_TABLE_ID = 'classes';

export const CV_TECHNOLOGIES_TABLE_ID = 'cv_technologies';

export const HARDCODED_CLASSES: readonly HardcodedClass[] = [
  // ── Mixins: small reusable attribute sets ─────────────────────────────────
  {
    id: 'described',
    name: 'Described',
    color: '#94a3b8',
    superclassIds: [],
    attributes: [{ id: 'description', title: 'Description', type: 'text', description: 'Hashtags like #Rust become topic links on the website.' }],
  },
  {
    id: 'dated',
    name: 'Dated',
    color: '#94a3b8',
    superclassIds: [],
    attributes: [
      { id: 'time_start', title: 'Start', type: 'text', description: 'e.g. "September 2023" or 2019' },
      { id: 'time_end', title: 'End', type: 'text', description: 'Empty = ongoing' },
    ],
  },
  {
    id: 'located',
    name: 'Located',
    color: '#94a3b8',
    superclassIds: [],
    attributes: [
      { id: 'locations', title: 'Locations', type: 'text' },
      { id: 'flags', title: 'Flags', type: 'text', description: 'Space-separated country codes, e.g. "es uk us"' },
    ],
  },
  {
    id: 'branded',
    name: 'Branded',
    color: '#94a3b8',
    superclassIds: [],
    attributes: [{ id: 'logo_file_name', title: 'Logo file', type: 'text', description: 'Path under the website\'s logos folder' }],
  },
  {
    id: 'skill',
    name: 'Skill',
    color: '#94a3b8',
    superclassIds: [],
    attributes: [
      { id: 'level_have', title: 'Level', type: 'text', description: 'beginner / intermediate / advanced / expert' },
      { id: 'level_want', title: 'Aimed level', type: 'text', description: 'beginner / intermediate / advanced / expert' },
    ],
  },

  // ── CV ────────────────────────────────────────────────────────────────────
  {
    id: 'organization',
    name: 'Organization',
    color: '#f97316',
    superclassIds: ['described', 'dated', 'located', 'branded'],
    attributes: [{ id: 'linkedin_recommendations', title: 'LinkedIn recommendations', type: 'integer' }],
  },
  {
    id: 'project',
    name: 'Project',
    color: '#0ea5e9',
    superclassIds: ['described'],
    attributes: [
      { id: 'roles', title: 'Roles', type: 'text' },
      { id: 'technologies', title: 'Technologies', type: 'reference', refTableId: CV_TECHNOLOGIES_TABLE_ID, multiple: true },
      { id: 'show_icons', title: 'Show skill icons', type: 'boolean', description: 'Empty = shown' },
    ],
  },
  {
    id: 'technology',
    name: 'Technology',
    color: '#22c55e',
    superclassIds: ['skill'],
    attributes: [{ id: 'experience_group', title: 'Experience group', type: 'text', description: 'e.g. "Main Experience"' }],
  },
];

const CLASSES_BY_ID = new Map(HARDCODED_CLASSES.map((hardcodedClass) => [hardcodedClass.id, hardcodedClass]));

export const HARDCODED_CLASS_IDS: ReadonlySet<string> = new Set(CLASSES_BY_ID.keys());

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

/**
 * Inherited then own attributes (superclasses first, so they read naturally as columns). A more
 * specific class's attribute replaces an inherited one with the same id, keeping its place.
 */
export function classAttributes(classId: string): ClassAttribute[] {
  const attributes = new Map<string, ClassAttribute>();
  const visited = new Set<string>();
  const visit = (id: string) => {
    const hardcodedClass = CLASSES_BY_ID.get(id);
    if (!hardcodedClass || visited.has(id)) return;
    visited.add(id);
    hardcodedClass.superclassIds.forEach(visit);
    hardcodedClass.attributes.forEach((attribute) => attributes.set(attribute.id, attribute));
  };
  visit(classId);
  return [...attributes.values()];
}
