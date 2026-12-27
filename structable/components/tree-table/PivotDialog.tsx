'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as Popover from '@radix-ui/react-popover';
import { Plus, X } from 'lucide-react';
import DialogCloseButton from '../ui/DialogCloseButton';
import SearchFilterPopup, { type SearchFilterItemProps } from '../SearchFilterPopup';
import { named, searchList } from '../../utils/listSearch';
import {
  computePivot, DATE_GROUPINGS, PIVOT_AGGREGATES,
  type DateGrouping, type PivotAggregate, type PivotField, type PivotGroup, type PivotOrder, type PivotSetup, type PivotValue, type ReadValue,
} from '../../services/pivot';
import { formatNumber } from '../../utils/quantity';

/** A column of the view as the pivot offers it. */
export type PivotSource = { id: string; label: string; kind: 'number' | 'date' | 'other' };

const shown = (value: number | null) => (value === null ? '' : formatNumber(value));

const ORDERS: Record<PivotOrder, string> = { name: 'By name', largest: 'Largest first', smallest: 'Smallest first' };

function SourceOption({ item }: SearchFilterItemProps<PivotSource>) {
  return <span>{item.label}</span>;
}

/** "+ Add": the view's columns, searchable. */
function AddField({ label, sources, onPick }: { label: string; sources: PivotSource[]; onPick: (source: PivotSource) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const close = () => { setOpen(false); setQuery(''); };
  const found = searchList(sources, query, (source) => named(source.label));
  return (
    <Popover.Root open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <Popover.Trigger asChild>
        <button type="button" className="pivot-add" aria-label={`Add: ${label}`}><Plus size={14} aria-hidden /> Add</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} collisionPadding={16} className="view-settings-popover pivot-fields" aria-label={label} onEscapeKeyDown={(e) => e.stopPropagation()}>
          <SearchFilterPopup
            query={query}
            onQueryChange={setQuery}
            placeholder="Find a column"
            label="Find a column"
            items={found.items}
            closest={found.closest}
            itemKey={(source) => source.id}
            ItemComponent={SourceOption}
            context={undefined}
            onSelect={(source) => { onPick(source); close(); }}
            onEscape={close}
            escapeClearsFirst
            autoFocus
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Chip({ name, onRemove, children }: { name: string; onRemove: () => void; children?: ReactNode }) {
  return (
    <span className="pivot-chip">
      {children}
      <span>{name}</span>
      <button type="button" aria-label={`Remove ${name}`} title="Remove" onClick={onRemove}><X size={12} aria-hidden /></button>
    </span>
  );
}

function Choice<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: Record<T, string>; onChange: (value: T) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {(Object.keys(choices) as T[]).map((choice) => <option key={choice} value={choice}>{choices[choice]}</option>)}
    </select>
  );
}

const replaced = <T,>(list: T[], index: number, item: T): T[] => list.map((old, i) => (i === index ? item : old));
const without = <T,>(list: T[], index: number): T[] => list.filter((_, i) => i !== index);

type Named = (fieldId: string) => string;

/** The fields rows are grouped by, down or across. */
function GroupFields({ label, fields, sources, nameOf, onChange }: {
  label: string; fields: PivotField[]; sources: PivotSource[]; nameOf: Named; onChange: (fields: PivotField[]) => void;
}) {
  const free = sources.filter((source) => !fields.some((field) => field.fieldId === source.id));
  return (
    <div className="pivot-part" role="group" aria-label={label}>
      <span className="pivot-part-label">{label}</span>
      {fields.map((field, index) => (
        <Chip key={field.fieldId} name={nameOf(field.fieldId)} onRemove={() => onChange(without(fields, index))}>
          {field.by && (
            <Choice<DateGrouping> label={`${nameOf(field.fieldId)}: group`} value={field.by} choices={DATE_GROUPINGS} onChange={(by) => onChange(replaced(fields, index, { ...field, by }))} />
          )}
        </Chip>
      ))}
      <AddField label={label} sources={free} onPick={(source) => onChange([...fields, source.kind === 'date' ? { fieldId: source.id, by: 'month' } : { fieldId: source.id }])} />
    </div>
  );
}

const valueName = (value: PivotValue, nameOf: Named) => (value.fieldId ? nameOf(value.fieldId) : 'Rows');

function ValueFields({ values, sources, nameOf, onChange }: { values: PivotValue[]; sources: PivotSource[]; nameOf: Named; onChange: (values: PivotValue[]) => void }) {
  /** A pivot always shows something: without any value, how many rows there are. */
  const change = (next: PivotValue[]) => onChange(next.length ? next : [{ aggregate: 'COUNTA' }]);
  const add = (source: PivotSource) => {
    const added: PivotValue = { fieldId: source.id, aggregate: source.kind === 'number' ? 'SUM' : 'COUNTA' };
    const onlyCounting = values.length === 1 && !values[0].fieldId;
    onChange(onlyCounting ? [added] : [...values, added]);
  };
  return (
    <div className="pivot-part" role="group" aria-label="Values">
      <span className="pivot-part-label">Values</span>
      {values.map((value, index) => (
        <Chip key={`${index}:${value.fieldId ?? ''}`} name={valueName(value, nameOf)} onRemove={() => change(without(values, index))}>
          {value.fieldId
            ? <Choice<PivotAggregate> label={`${nameOf(value.fieldId)}: total`} value={value.aggregate} choices={PIVOT_AGGREGATES} onChange={(aggregate) => onChange(replaced(values, index, { ...value, aggregate }))} />
            : <span className="pivot-part-label">Count</span>}
        </Chip>
      ))}
      <AddField label="Values" sources={sources} onPick={add} />
    </div>
  );
}

function PivotGrid<Row>({ rows, setup, read, nameOf }: { rows: readonly Row[]; setup: PivotSetup; read: ReadValue<Row>; nameOf: Named }) {
  const pivot = useMemo(() => computePivot(rows, setup, read), [rows, setup, read]);
  const valueNames = setup.values.map((value) => (value.fieldId ? `${PIVOT_AGGREGATES[value.aggregate]} of ${nameOf(value.fieldId)}` : 'Rows'));
  const several = setup.values.length > 1;
  const across = setup.columns.length > 0;
  const labelColumns = Math.max(setup.rows.length, 1);
  const numbers = (rowKey: string | undefined, column: PivotGroup | undefined, isTotal: boolean) => pivot.totals(rowKey, column?.key).map((value, index) => (
    <td key={`${column?.key ?? 'total'}:${index}`} className={`${isTotal ? 'pivot-total' : ''}${value !== null && value < 0 ? ' pivot-negative' : ''}`}>{shown(value)}</td>
  ));
  const line = (rowKey: string | undefined) => (
    <>
      {pivot.columnGroups.map((column) => numbers(rowKey, column, rowKey === undefined))}
      {numbers(rowKey, undefined, across || rowKey === undefined)}
    </>
  );
  return (
    <div className="pivot-scroll" tabIndex={0} role="region" aria-label="Pivot table">
      <table className="pivot-table">
        <thead>
          <tr>
            {setup.rows.length === 0 ? <th rowSpan={across && several ? 2 : 1} /> : setup.rows.map((field) => <th key={field.fieldId} rowSpan={across && several ? 2 : 1}>{nameOf(field.fieldId)}</th>)}
            {pivot.columnGroups.map((column) => <th key={column.key} colSpan={setup.values.length} className="pivot-number">{column.labels.join(' · ')}</th>)}
            {across
              ? <th colSpan={setup.values.length} className="pivot-number">{several ? 'Total' : `Total (${valueNames[0]})`}</th>
              : valueNames.map((name, index) => <th key={index} className="pivot-number">{name}</th>)}
          </tr>
          {across && several && (
            <tr>
              {[...pivot.columnGroups.map((column) => column.key), 'total'].flatMap((key) => valueNames.map((name, index) => <th key={`${key}:${index}`} className="pivot-number">{name}</th>))}
            </tr>
          )}
        </thead>
        <tbody>
          {pivot.rowGroups.map((group) => (
            <tr key={group.key}>
              {group.labels.map((label, index) => <th key={index} scope="row">{label}</th>)}
              {line(group.key)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={labelColumns}>Total{setup.rows.length > 0 && ` (${pivot.rowGroups.length})`}</th>
            {line(undefined)}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

type Props<Row> = {
  setup: PivotSetup;
  onChange: (setup: PivotSetup) => void;
  rows: readonly Row[];
  /** How many rows the view has in all (more than `rows` when it is shown in pages). */
  totalRows: number;
  sources: PivotSource[];
  read: ReadValue<Row>;
  onClose: () => void;
};

/** The view's rows as a pivot table; its setup is saved with the view as it is changed. */
export default function PivotDialog<Row>({ setup, onChange, rows, totalRows, sources, read, onClose }: Props<Row>) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  const nameOf = (fieldId: string) => sources.find((source) => source.id === fieldId)?.label ?? 'a deleted column';
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog pivot-dialog" role="dialog" aria-modal="true" aria-label="Pivot table" onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Pivot table</h2>
        <p className="dialog-context">
          {totalRows > rows.length
            ? `Only the ${rows.length} rows loaded, of ${totalRows}. For all of them: manual order, with “Whole outline” on in Settings.`
            : `Over ${rows.length} rows. Saved with this view.`}
        </p>
        <div className="pivot-setup">
          <GroupFields label="Rows" fields={setup.rows} sources={sources} nameOf={nameOf} onChange={(next) => onChange({ ...setup, rows: next })} />
          <GroupFields label="Columns" fields={setup.columns} sources={sources} nameOf={nameOf} onChange={(next) => onChange({ ...setup, columns: next })} />
          <ValueFields values={setup.values} sources={sources} nameOf={nameOf} onChange={(values) => onChange({ ...setup, values })} />
          <div className="pivot-part">
            <span className="pivot-part-label">Order</span>
            <Choice<PivotOrder> label="Order of the rows" value={setup.order} choices={ORDERS} onChange={(order) => onChange({ ...setup, order })} />
          </div>
        </div>
        <PivotGrid rows={rows} setup={setup} read={read} nameOf={nameOf} />
      </div>
    </div>,
    document.body,
  );
}
