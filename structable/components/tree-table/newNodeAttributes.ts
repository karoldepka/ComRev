import type { DataRow } from '../../types/table';
import { NOT_COPIED_FIELDS } from '../../services/rowTree';
import { wordsOf } from '../actionKeywords';
import { parseCellText } from './cellText';
import {
  CLASSES_COL_ID, FULL_NAME_COL_ID, isBooleanColumn, isFileColumn, isNumberColumn, isRatingColumn, isReferenceColumn, isTimestampColumn, isTriStateColumn,
  PARENT_CHILD_FIELD_ID, type Column,
} from './columns';

/** What decides which columns a new node can be given values in: whether they can be written, and are its attributes. */
export type AttributeRules = {
  /** The column's cells can be edited at all (not read-only, not calculated). */
  isEditable: (columnId: string) => boolean;
  /** A node like `row` (only its classes are known yet) has the column's attribute. */
  hasAttribute: (row: DataRow, columnId: string) => boolean;
};

/**
 * The attributes a new node of `classIds` can be given in the Add dialog, required ones first, else in the table's
 * order: every value column
 * typed in as text, picked as nodes, given as files, or set per instance of a matrix attribute (not the name, its
 * classes or children, the app's own fields, groups, formulas, or parts of nested values) that its classes have.
 * Required attributes of every kind are asked here, so a required file or matrix attribute can be satisfied at
 * creation instead of only being marked empty afterwards.
 */
export function newNodeAttributes(columns: readonly Column[], classIds: readonly string[], rules: AttributeRules): Column[] {
  const newNode: DataRow = { id: '', [CLASSES_COL_ID]: [...classIds] };
  const structure = new Set([FULL_NAME_COL_ID, CLASSES_COL_ID, PARENT_CHILD_FIELD_ID, ...NOT_COPIED_FIELDS]);
  const attributes = columns.filter((column) => {
    // A matrix attribute is asked per instance (its sub-columns); whether the node has it is the attribute's own.
    const attributeId = column.matrix?.columnId ?? column.id;
    return !structure.has(column.id) && !column.readOnly
      && !column.isGroup && !column.formula && (!column.sourcePath?.length || column.matrix)
      && (isReferenceColumn(column) || isFileColumn(column) || parseCellText(column, '').ok)
      && rules.isEditable(attributeId) && rules.hasAttribute(newNode, attributeId);
  });
  return [...attributes.filter((column) => column.required), ...attributes.filter((column) => !column.required)];
}

/** What a required attribute left empty says under its box. */
export const REQUIRED_MESSAGE = 'Required: give it a value';

/** Every typed word starts a word of the attribute's name ("st 7" finds "Stars 7d"); nothing typed: all. */
export function attributeMatches(column: Column, query: string): boolean {
  const words = wordsOf(column.label);
  return wordsOf(query).every((term) => words.some((word) => word.startsWith(term)));
}

/** How an attribute's value is given: nodes picked (a reference), yes / no picked, everything else typed as text. */
export function attributeInputKind(column: Column): 'reference' | 'file' | 'yes-no' | 'text' {
  if (isReferenceColumn(column)) return 'reference';
  if (isFileColumn(column)) return 'file';
  return isBooleanColumn(column) ? 'yes-no' : 'text';
}

/** How an attribute is named in the Add dialog: a matrix cell by its attribute and instance ("Scores: Ada"). */
export function attributeFieldLabel(column: Column): string {
  return column.matrix && column.attributeLabel ? `${column.attributeLabel}: ${column.label}` : column.label;
}

/** One matrix cell to store for the new node (matrix values live apart from the node's own cells). */
export type MatrixAttributeValue = { columnId: string; instanceId: string; value: unknown };

/** An example of what the attribute's box takes. */
export function attributePlaceholder(column: Column): string {
  if (isTimestampColumn(column)) return 'e.g. 2026-12-21 14:30';
  if (isRatingColumn(column)) return 'e.g. 4';
  if (isNumberColumn(column)) return 'e.g. 1234.5, 25% or $12.50';
  return '';
}

/** The choices of a yes / no attribute: "not set" first (the only blank one of a three-state column too). */
export function yesNoChoices(column: Column): { text: string; label: string }[] {
  return [{ text: '', label: isTriStateColumn(column) ? 'Not set' : '—' }, { text: 'yes', label: 'Yes' }, { text: 'no', label: 'No' }];
}

/**
 * The typed texts and picked nodes as the new node's values, read as if typed into its cells; a blank one is left out
 * (the cell stays empty), unless the attribute is required: then it is an error, as is a text that can't be read
 * (never a value). Picked nodes are
 * kept as a list where the column holds several (`isMultiple`), else as the one picked.
 */
export function attributeValues(
  columns: readonly Column[],
  texts: Readonly<Record<string, string>>,
  picked: Readonly<Record<string, readonly string[]>> = {},
  isMultiple: (column: Column) => boolean = () => false,
  files: Readonly<Record<string, readonly unknown[]>> = {},
): {
  values: Record<string, unknown>;
  errors: Record<string, string>;
  matrixValues: MatrixAttributeValue[];
} {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const matrixValues: MatrixAttributeValue[] = [];
  for (const column of columns) {
    if (isReferenceColumn(column)) {
      const ids = picked[column.id] ?? [];
      if (ids.length > 0) values[column.id] = isMultiple(column) ? [...ids] : ids[0];
      else if (column.required) errors[column.id] = REQUIRED_MESSAGE;
      continue;
    }
    if (isFileColumn(column)) {
      const given = files[column.id] ?? [];
      if (given.length > 0) values[column.id] = [...given];
      else if (column.required) errors[column.id] = REQUIRED_MESSAGE;
      continue;
    }
    const text = texts[column.id] ?? '';
    if (text.trim() === '') {
      if (column.required) errors[column.id] = REQUIRED_MESSAGE;
      continue;
    }
    const parsed = parseCellText(column, text);
    if (!parsed.ok) errors[column.id] = parsed.reason;
    else if (column.matrix) matrixValues.push({ columnId: column.matrix.columnId, instanceId: column.matrix.instanceId, value: parsed.value });
    else values[column.id] = parsed.value;
  }
  return { values, errors, matrixValues };
}
