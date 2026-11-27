#!/usr/bin/env node
/**
 * The CV (InnoTopic website) in Structable: organizations with their projects as child rows in
 * table `cv`, technologies in table `cv_technologies` (projects link to them). Classes come from
 * services/hardcodedClasses.ts.
 *
 *   push  InnoTopic .ts data → Structable. Syncs the hardcoded classes, creates the tables and
 *         columns, and adds only rows whose name is missing, so it never overwrites Structable edits.
 *   pull  Structable → <source>/src/app/work-projects/cv.snapshot.json, which the website reads.
 *
 * --source <dir>  InnoTopic website root (the folder holding src/app)
 * --api <url>     backend_rs REST base (default: $NEXT_PUBLIC_API_URL, else http://localhost:3001)
 */

import esbuild from 'esbuild';
import { generateNKeysBetween } from 'fractional-indexing';
import { readFileSync, writeFileSync } from 'fs';
import { nanoid } from 'nanoid';
import { join } from 'path';
import { createTable, fetchAllRows, patchCell, upsertColumn, upsertRows } from '../../fe/utils/structable-api.ts';
import { classAttributes, CV_TECHNOLOGIES_TABLE_ID } from '../services/hardcodedClasses.ts';
import { apiBaseFromArgs, syncHardcodedClasses } from './sync-classes.mjs';

const CV_TABLE_ID = 'cv';
const ROW_ORDER_SORT = 'position:asc';
/** Parallel per-row requests (classes, positions). */
const REQUEST_CONCURRENCY = 8;
/** Column types matching structable/components/tree-table/columns.ts: ['reference', 'array'] = multi-select reference. */
const REFERENCE_TYPE = 'reference';
const ARRAY_TYPE = 'array';

// ── Reading the InnoTopic source ───────────────────────────────────────────────

/** Bundles the website's data modules (extensionless TS imports) and returns their exports. */
async function loadSourceModules(sourceDir) {
  const contents = `
    export { WorkOrganisationsAndProjectsData } from './work-projects/work-projects-data';
    export { WorkExperienceData } from './skills/work-experience-data';
  `;
  const result = await esbuild.build({
    stdin: { contents, resolveDir: join(sourceDir, 'src', 'app'), loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'error',
  });
  const code = Buffer.from(result.outputFiles[0].text).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}

const textOf = (value) => (value === undefined || value === null || value === '' ? undefined : String(value));

/** Drops undefined fields, so new rows only get the cells the source has. */
const definedFields = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

async function readSourceCv(sourceDir) {
  const modules = await loadSourceModules(sourceDir);
  const organizations = Object.entries(modules.WorkOrganisationsAndProjectsData.instance)
    .filter(([, organization]) => organization?.projects)
    .map(([name, organization]) => ({
      name,
      values: definedFields({
        description: textOf(organization.description),
        time_start: textOf(organization.time?.[0]),
        time_end: textOf(organization.time?.[1]),
        locations: textOf(organization.locations),
        flags: textOf(organization.flags),
        logo_file_name: textOf(organization.logoFileName),
        linkedin_recommendations: organization.linkedInRecommendations,
      }),
      projects: Object.entries(organization.projects).map(([projectName, project]) => ({
        name: projectName,
        technologyNames: Object.keys(project.topicsById ?? {}),
        values: definedFields({
          roles: textOf(project.roles),
          description: textOf(project.description),
          show_icons: project.showIcons,
        }),
      })),
    }));

  const technologies = new Map();
  for (const group of Object.values(new modules.WorkExperienceData())) {
    for (const [name, topic] of Object.entries(group.topics ?? {})) {
      if (technologies.has(name)) continue;
      technologies.set(name, definedFields({
        experience_group: textOf(group.title),
        level_have: textOf(topic.skillLevels?.have),
        level_want: textOf(topic.skillLevels?.want),
      }));
    }
  }
  // Technologies only projects mention still get a row, without levels.
  for (const name of organizations.flatMap((organization) => organization.projects.flatMap((project) => project.technologyNames))) {
    if (!technologies.has(name)) technologies.set(name, {});
  }
  return { organizations, technologies };
}

// ── Writing to Structable ──────────────────────────────────────────────────────

async function forEachLimited(items, limit, action) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await action(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Structable column `types` and storage `data_types` for a class attribute. */
function columnTypes(attribute) {
  switch (attribute.type) {
    case 'reference':
      // The cell holds the referenced row id(s).
      return { types: attribute.multiple ? [REFERENCE_TYPE, ARRAY_TYPE] : [REFERENCE_TYPE], data_types: ['text'] };
    case 'integer':
      return { types: ['integer'], data_types: ['numeric'] };
    case 'boolean':
      return { types: ['boolean'], data_types: ['boolean'] };
    default:
      return { types: ['text'], data_types: ['text'] };
  }
}

/**
 * One column per attribute, in the given order (duplicates dropped). Pass the attributes of the
 * classes whose instances live in the table, plus any standalone attributes the table needs.
 */
async function upsertAttributeColumns(apiBase, tableId, attributeList) {
  const attributes = [...new Map(attributeList.map((attribute) => [attribute.id, attribute])).values()];
  for (const [index, attribute] of attributes.entries()) {
    await upsertColumn(apiBase, tableId, attribute.id, {
      title: attribute.title,
      description: attribute.description,
      ...columnTypes(attribute),
      ref_table_id: attribute.refTableId ?? null,
      position_after: attributes[index - 1]?.id ?? 'full_name',
      position_before: attributes[index + 1]?.id ?? null,
    });
  }
}

const lastPosition = (rows) => rows.map((row) => row.position).filter(Boolean).sort().at(-1) ?? null;

/**
 * Creates rows (in one batch), then gives each its class and, for top-level rows, a manual-order
 * position after `afterPosition`. Returns the new rows' ids in order.
 */
async function createRows(apiBase, tableId, rows, { classId, afterPosition }) {
  if (rows.length === 0) return [];
  const withIds = rows.map((row) => ({ id: nanoid(), ...row }));
  await upsertRows(apiBase, tableId, withIds);
  const positions = afterPosition === undefined ? [] : generateNKeysBetween(afterPosition, null, withIds.length);
  await forEachLimited(withIds.map((row, index) => ({ row, position: positions[index] })), REQUEST_CONCURRENCY, async ({ row, position }) => {
    await patchCell(apiBase, tableId, row.id, 'classes', [classId]);
    if (position) await patchCell(apiBase, tableId, row.id, 'position', position);
  });
  return withIds.map((row) => row.id);
}

async function pushTechnologies(apiBase, technologies) {
  const existing = await fetchAllRows(apiBase, CV_TECHNOLOGIES_TABLE_ID, { sort: ROW_ORDER_SORT });
  const idByName = new Map(existing.map((row) => [row.full_name, String(row.id)]));
  const missing = [...technologies].filter(([name]) => !idByName.has(name));
  const newIds = await createRows(
    apiBase,
    CV_TECHNOLOGIES_TABLE_ID,
    missing.map(([name, values]) => ({ full_name: name, ...values })),
    { classId: 'technology', afterPosition: lastPosition(existing) },
  );
  missing.forEach(([name], index) => idByName.set(name, newIds[index]));
  console.log(`  technologies: ${missing.length} added, ${existing.length} already there`);
  return idByName;
}

async function pushOrganizations(apiBase, organizations, technologyIdByName) {
  const existing = await fetchAllRows(apiBase, CV_TABLE_ID, { sort: ROW_ORDER_SORT });
  const rowById = new Map(existing.map((row) => [String(row.id), row]));
  const childIds = new Set(existing.flatMap((row) => row.parent_child ?? []));
  const topLevelByName = new Map(existing.filter((row) => !childIds.has(String(row.id))).map((row) => [row.full_name, row]));
  let afterPosition = lastPosition(existing);
  let addedOrganizations = 0;
  let addedProjects = 0;

  for (const organization of organizations) {
    let organizationRow = topLevelByName.get(organization.name);
    if (!organizationRow) {
      const [id] = await createRows(apiBase, CV_TABLE_ID, [{ full_name: organization.name, ...organization.values }], {
        classId: 'organization',
        afterPosition,
      });
      organizationRow = { id, parent_child: [] };
      addedOrganizations++;
    }
    afterPosition = generateNKeysBetween(afterPosition, null, 1)[0];

    const projectIds = (organizationRow.parent_child ?? []).map(String);
    const existingProjectNames = new Set(projectIds.map((id) => rowById.get(id)?.full_name));
    const missingProjects = organization.projects.filter((project) => !existingProjectNames.has(project.name));
    const newProjectIds = await createRows(
      apiBase,
      CV_TABLE_ID,
      missingProjects.map((project) => ({
        full_name: project.name,
        ...project.values,
        technologies: project.technologyNames.map((name) => technologyIdByName.get(name)).filter(Boolean),
      })),
      { classId: 'project' },
    );
    if (newProjectIds.length > 0) {
      await patchCell(apiBase, CV_TABLE_ID, String(organizationRow.id), 'parent_child', [...projectIds, ...newProjectIds]);
    }
    addedProjects += newProjectIds.length;
  }
  console.log(`  organizations: ${addedOrganizations} added; projects: ${addedProjects} added`);
}

async function push(apiBase, sourceDir) {
  const { organizations, technologies } = await readSourceCv(sourceDir);
  await syncHardcodedClasses(apiBase);
  await createTable(apiBase, {
    id: CV_TECHNOLOGIES_TABLE_ID,
    title: 'CV Technologies',
    description: 'Technologies of the InnoTopic CV, with skill levels. Projects in table cv link to them.',
  });
  await createTable(apiBase, {
    id: CV_TABLE_ID,
    title: 'CV',
    description: 'InnoTopic CV: organizations, with their projects as child rows. Website snapshot: npm run cv:pull (in structable/).',
  });
  await upsertAttributeColumns(apiBase, CV_TECHNOLOGIES_TABLE_ID, classAttributes('technology'));
  await upsertAttributeColumns(apiBase, CV_TABLE_ID, ['organization', 'project'].flatMap(classAttributes));
  const technologyIdByName = await pushTechnologies(apiBase, technologies);
  await pushOrganizations(apiBase, organizations, technologyIdByName);
  console.log('✓ CV pushed to Structable');
}

// ── Snapshot for the website ───────────────────────────────────────────────────

/** Years were numbers in the source (e.g. [2019, 2020]); keep them numbers for the website. */
const timeValue = (value) => (/^\d+$/.test(value ?? '') ? Number(value) : value);

async function pull(apiBase, sourceDir) {
  const [cvRows, technologyRows] = await Promise.all([
    fetchAllRows(apiBase, CV_TABLE_ID, { sort: ROW_ORDER_SORT }),
    fetchAllRows(apiBase, CV_TECHNOLOGIES_TABLE_ID, { sort: ROW_ORDER_SORT }),
  ]);
  const technologyNameById = new Map(technologyRows.map((row) => [String(row.id), row.full_name]));
  const rowById = new Map(cvRows.map((row) => [String(row.id), row]));
  const hasClass = (row, classId) => (row.classes ?? []).includes(classId);

  const organizations = cvRows.filter((row) => hasClass(row, 'organization')).map((row) => definedFields({
    id: row.id,
    name: row.full_name,
    flags: textOf(row.flags),
    locations: textOf(row.locations),
    description: textOf(row.description),
    time: [timeValue(textOf(row.time_start)), timeValue(textOf(row.time_end))].filter((value) => value !== undefined),
    logoFileName: textOf(row.logo_file_name),
    linkedInRecommendations: row.linkedin_recommendations ?? undefined,
    projects: (row.parent_child ?? []).map((id) => rowById.get(String(id))).filter((child) => child && hasClass(child, 'project')).map((project) => definedFields({
      id: project.id,
      name: project.full_name,
      roles: textOf(project.roles),
      description: textOf(project.description),
      showIcons: project.show_icons ?? undefined,
      technologies: (project.technologies ?? []).map((id) => technologyNameById.get(String(id))).filter(Boolean),
    })),
  }));
  const technologies = technologyRows.map((row) => definedFields({
    id: row.id,
    name: row.full_name,
    group: textOf(row.experience_group),
    have: textOf(row.level_have),
    want: textOf(row.level_want),
  }));

  const snapshotPath = join(sourceDir, 'src', 'app', 'work-projects', 'cv.snapshot.json');
  const previous = (() => {
    try { return JSON.parse(readFileSync(snapshotPath, 'utf8')); } catch { return null; }
  })();
  if (previous && JSON.stringify({ ...previous, exportedAt: null }) === JSON.stringify({ exportedAt: null, organizations, technologies })) {
    console.log(`✓ Snapshot already matches Structable (${organizations.length} organizations, ${technologies.length} technologies).`);
    return;
  }
  writeFileSync(snapshotPath, `${JSON.stringify({ exportedAt: new Date().toISOString(), organizations, technologies }, null, 2)}\n`);
  console.log(`✓ Wrote ${organizations.length} organizations, ${technologies.length} technologies to ${snapshotPath}`);
}

// ── CLI ────────────────────────────────────────────────────────────────────────

const [command, ...rest] = process.argv.slice(2);
const sourceIndex = rest.indexOf('--source');
const sourceDir = sourceIndex >= 0 ? rest[sourceIndex + 1] : process.env.INNOTOPIC_WEBSITE_DIR;
const commands = { push, pull };
if (!commands[command] || !sourceDir) {
  console.error('Usage: cv-structable.mjs <push|pull> --source <InnoTopic website root> [--api <url>]');
  process.exit(1);
}
commands[command](apiBaseFromArgs(rest), sourceDir).catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
