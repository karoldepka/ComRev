'use client';

import SelectionStatsButton, { type SelectionSummary } from './SelectionStatsButton';
import React, { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Download, Ellipsis, FileUp, EyeOff, History, Replace, Sheet, SlidersHorizontal, Trash2, type LucideIcon } from 'lucide-react';
import JobsIndicator from '../JobsIndicator';
import { named, searchList } from '../../utils/listSearch';
import SearchFilterPopup, { type SearchFilterItemProps } from '../SearchFilterPopup';
import type { useJobs } from '../../hooks/useJobs';
import ChildClassesSection from './ChildClassesSection';
import { MAX_CELL_LINES_OPTIONS } from './cellLines';
import { commandHint } from './tableCommands';
import type { RowClass } from '../../types/table';
import { ALL_ROWS } from '../../services/pagedRows';
import type { Column } from './columns';
import { DONE_FILTER_OPTIONS, type DoneFilter } from './useNodeCompletion';

const PER_PAGE_OPTIONS = [25, 50, 100, 250, 500, 1000, ALL_ROWS];

type Jobs = ReturnType<typeof useJobs>;

type Props = {
  total: number;
  page: number;
  totalPages: number;
  /** False when every row is on one page (zoomed, or the whole outline): no pager, no page size. */
  paged: boolean;
  onPageChange: (page: number) => void;
  perPage: number;
  onPerPageChange: (perPage: number) => void;
  maxCellLines: number;
  onMaxCellLinesChange: (maxLines: number) => void;
  hiddenRowCount: number;
  hiddenColumnIds: string[];
  /** Subclasses' columns left out by the setting (0: none); shown with the hidden columns, with how to show them. */
  leftOutSubclassColumns: number;
  onShowSubclassColumns: () => void;
  allLeafColumns: Column[];
  showRowNumbers: boolean;
  onShowRowNumbers: () => void;
  /** The "+" column at the end (adds a column). */
  showAddColumn: boolean;
  onShowAddColumn: () => void;
  onShowColumn: (id: string) => void;
  onShowAll: () => void;
  /** Hides every column but the tree column, '#' and the "+" column; undefined when there is nothing to hide. */
  onHideAllExceptTree?: () => void;
  /** Open the Columns setup TreeTable view for the current table. */
  onOpenColumnsSetup?: () => void;
  /** Whether the table may be changed: offers what changes it, and its history and bin. */
  mayEdit: boolean;
  onAiFill: () => void;
  onAiFillClasses: () => void;
  jobs: Jobs['jobs'];
  jobActions: Jobs['actions'];
  doneFilter: DoneFilter;
  onDoneFilterChange: (filter: DoneFilter) => void;
  onOpenRecycleBin: () => void;
  /** Who changed what in this table (and everywhere). */
  onOpenHistory: () => void;
  /** Download or copy the table as CSV, Markdown, OPML or text. */
  onOpenExport: () => void;
  /** Keep the table in a Google Sheet; undefined for who may not decide that, and where there is no table. */
  onOpenGoogleSheet?: () => void;
  /** It is kept in one: shown on the item. */
  isInGoogleSheet?: boolean;
  /** Bring rows or an outline in from a file; undefined where the table takes none (columns setup). */
  onOpenImport?: () => void;
  /** Find and replace in the cells shown (Ctrl+H). */
  onOpenFindReplace: () => void;
  /** About the selected cells (count, and sum / average… of numbers), when more than one is selected. */
  selectionSummary?: SelectionSummary | null;
  /** The filters in force, each removable (rows left out must never look lost). */
  filterChips?: React.ReactNode;
  /** All classes, and the ones this view allows as children of its nodes (none offered when not a node view). */
  classes: RowClass[];
  childClassIds: string[];
  /** The rules of this table's own classes (ClassRulesSection), at the end of the view settings. */
  classRules?: React.ReactNode;
  onChildClassIdsChange?: (classIds: string[] | null) => void;
  inheritanceTreeView?: boolean;
  onInheritanceTreeViewChange?: (enabled: boolean) => void;
};

/** All / Not done / Done: which nodes the tree shows. */
function DoneFilterSwitch({ value, onChange }: { value: DoneFilter; onChange: (filter: DoneFilter) => void }) {
  return (
    <span className="done-filter" role="group" aria-label="Show nodes">
      {DONE_FILTER_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className="done-filter-option"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </span>
  );
}

export default function TableFooter(props: Props) {
  const { total, page, totalPages, paged, onPageChange, perPage, onPerPageChange, hiddenRowCount } = props;
  return (
    <div className="table-note">
      {/* Pagination together: where you are, how to move, how many per page. */}
      <span className="table-pagination">
        <span className="table-note-count">
          {total.toLocaleString()} {total === 1 ? 'row' : 'rows'}{paged && <span className="hidden md:inline"> — page {page} of {totalPages}</span>}
        </span>
        {props.filterChips}
        {props.selectionSummary && (
          <SelectionStatsButton summary={props.selectionSummary} />
        )}
        {paged && (
          <>
            <span className="table-pager">
              <button type="button" aria-label="Previous page" onClick={() => onPageChange(Math.max(1, page - 1))} disabled={page <= 1}>
                ←<span className="hidden md:inline"> Prev</span>
              </button>
              <span className="md:hidden">{page}/{totalPages}</span>
              <button type="button" aria-label="Next page" onClick={() => onPageChange(Math.min(totalPages, page + 1))} disabled={page >= totalPages}>
                <span className="hidden md:inline">Next </span>→
              </button>
            </span>
          </>
        )}
      </span>
      <div className="table-note-actions">
        <JobsIndicator jobs={props.jobs} actions={props.jobActions} />
        <TableActionsMenu props={props} />
      </div>
      {hiddenRowCount > 0 && (
        <span className="text-[0.81rem] text-app-muted md:ml-4">
          {hiddenRowCount} row{hiddenRowCount !== 1 ? 's' : ''} hidden
        </span>
      )}
    </div>
  );
}

function TableActionButtons({ props, onClose }: { props: Props; onClose: () => void }) {
  const run = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <>
      {props.mayEdit && <AiMenu onAiFill={props.onAiFill} onAiFillClasses={props.onAiFillClasses} onActionSelected={onClose} />}
      <ViewSettings {...props} />
      {props.mayEdit && (
        <>
          <FooterAction label="Recycle bin" title={`Recycle bin: deleted nodes (${commandHint('recycleBin')})`} Icon={Trash2} onClick={run(props.onOpenRecycleBin)} />
          <FooterAction label="History" title="History: who changed what, and when" Icon={History} onClick={run(props.onOpenHistory)} />
          <FooterAction label="Find and replace" title="Find and replace (Ctrl+H)" Icon={Replace} onClick={run(props.onOpenFindReplace)} />
        </>
      )}
      {props.onOpenImport && <FooterAction label="Import" title={`Import a file: CSV, TSV, OPML, Markdown or text (${commandHint('import')})`} Icon={FileUp} onClick={run(props.onOpenImport)} />}
      <FooterAction label="Export" title={`Export: download or copy as CSV, Markdown, OPML or text (${commandHint('export')})`} Icon={Download} onClick={run(props.onOpenExport)} />
      {props.onOpenGoogleSheet && (
        <FooterAction
          label="Google Sheet"
          title={props.isInGoogleSheet ? 'This table is kept in a Google Sheet: how it stands, and how to stop it' : 'Keep this table in a Google Sheet, always up to date'}
          Icon={Sheet}
          badge={props.isInGoogleSheet ? 'linked' : undefined}
          onClick={run(props.onOpenGoogleSheet)}
        />
      )}
      <HiddenColumnsControls {...props} />
    </>
  );
}

/** The table's actions (AI, view settings, recycle bin, history, find and replace, export) behind one button. */
function TableActionsMenu({ props }: { props: Props }) {
  const [open, setOpen] = useState(false);
  const activeFilter = DONE_FILTER_OPTIONS.find((option) => option.value === props.doneFilter && option.value !== 'all');
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="table-actions-trigger" title="Table actions: AI, view settings, recycle bin, history, find and replace, export, hidden columns">
          <Ellipsis size={16} aria-hidden />
          <span>Actions</span>
          {activeFilter && <span className="table-actions-filter">{activeFilter.label}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={16}
          className="table-actions-popover"
          aria-label="Table actions"
        >
          <TableActionButtons props={props} onClose={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function FooterAction({ label, title, Icon, badge, onClick }: {
  label: string;
  title: string;
  Icon: LucideIcon;
  badge?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="table-actions-item" title={title} onClick={onClick}>
      <Icon size={14} aria-hidden />
      <span>{label}</span>
      {badge && <span className="table-actions-filter">{badge}</span>}
    </button>
  );
}

/** The AI actions, one item of the table's actions. */
function AiMenu({ onAiFill, onAiFillClasses, onActionSelected }: Pick<Props, 'onAiFill' | 'onAiFillClasses'> & {
  onActionSelected: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const run = (action: () => void) => () => { setOpen(false); onActionSelected(); action(); };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="table-actions-item" title="AI actions">
          <span aria-hidden>✦</span><span>AI actions</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={6} collisionPadding={16} className="ai-menu-popover" role="menu">
          <button type="button" role="menuitem" onClick={run(onAiFill)} title={`A local model looks things up and fills cells (each with a note), adds columns or rows (${commandHint('aiFill')})`}>
            AI fill: cells, columns, rows
          </button>
          <button type="button" role="menuitem" onClick={run(onAiFillClasses)} title="Auto-assign Classes using local Ollama">
            AI Fill Classes
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** View settings: which nodes show (filters) and how cells display. An active filter is named on the item. */
function ViewSettings({
  maxCellLines, onMaxCellLinesChange, doneFilter, onDoneFilterChange, classes, childClassIds, classRules,
  onChildClassIdsChange, inheritanceTreeView = false, onInheritanceTreeViewChange,
  paged, perPage, onPerPageChange,
}: Props) {
  const activeFilter = DONE_FILTER_OPTIONS.find((option) => option.value === doneFilter && option.value !== 'all');
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="table-actions-item"
          title={activeFilter ? `Showing ${activeFilter.label.toLowerCase()} nodes only` : 'View settings'}
        >
          <SlidersHorizontal size={14} aria-hidden />
          <span>View settings</span>
          {activeFilter && <span className="table-actions-filter">{activeFilter.label}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="end" sideOffset={6} collisionPadding={16} className="view-settings-popover">
          <div className="view-settings-section">
            <span className="view-settings-heading">Show</span>
            <DoneFilterSwitch value={doneFilter} onChange={onDoneFilterChange} />
          </div>
          <div className="view-settings-section">
            <span className="view-settings-heading">Cells</span>
          {paged && (
            <FooterSelect
              inPopover
              title="Rows per page"
              label="Rows per page"
              value={perPage}
              options={PER_PAGE_OPTIONS.map((n) => ({ value: n, text: n === ALL_ROWS ? '(All)' : String(n) }))}
              onChange={onPerPageChange}
            />
          )}
          <FooterSelect
            inPopover
            title="Max lines shown per cell"
            label="Max lines per cell"
            value={maxCellLines}
            options={MAX_CELL_LINES_OPTIONS.map((n) => ({ value: n, text: n === 0 ? 'All' : String(n) }))}
            onChange={onMaxCellLinesChange}
          />
          </div>
          {onInheritanceTreeViewChange && (
            <div className="view-settings-section">
              <span className="view-settings-heading">Hierarchy</span>
              <label className="view-settings-class">
                <input
                  type="checkbox"
                  checked={inheritanceTreeView}
                  onChange={(event) => onInheritanceTreeViewChange(event.target.checked)}
                />
                <span>Show inheritance tree</span>
              </label>
              <span className="view-settings-hint">Classes appear under every class they inherit from. Edit “Part of” to change inheritance.</span>
            </div>
          )}
          {onChildClassIdsChange && classes.length > 0 && (
            <ChildClassesSection classes={classes} childClassIds={childClassIds} onChange={onChildClassIdsChange} />
          )}
          {classRules}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type FooterSelectProps = {
  title: string;
  /** In the footer it shows from md up (phones rely on the option text and title); in a popover always. */
  label?: string;
  inPopover?: boolean;
  value: number;
  options: { value: number; text: string }[];
  onChange: (value: number) => void;
};

function FooterSelect({ title, label, inPopover = false, value, options, onChange }: FooterSelectProps) {
  return (
    <label
      className={inPopover ? 'view-settings-field' : 'inline-flex items-center gap-1.5 text-[0.82rem] text-app-muted'}
      title={title}
    >
      {label && <span className={inPopover ? undefined : 'hidden md:inline'}>{label}</span>}
      <select
        aria-label={title}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="cursor-pointer rounded border border-app-border bg-app-surface px-1 py-px text-[0.82rem] text-app-fg"
      >
        {options.map((option) => <option key={option.value} value={option.value}>{option.text}</option>)}
      </select>
    </label>
  );
}

/** One "N hidden" button; the chips to re-show columns live in a popover so they never eat table height. */
type HiddenColumnChip = { id: string; label: string; show: () => void };

function HiddenColumnFilterItem({ item }: SearchFilterItemProps<HiddenColumnChip>) {
  return <span>{item.label}</span>;
}

/** The columns hidden here, each with how to show it again. */
function hiddenColumnChips({
  hiddenColumnIds, allLeafColumns, showRowNumbers, onShowRowNumbers, showAddColumn, onShowAddColumn, onShowColumn,
  leftOutSubclassColumns, onShowSubclassColumns,
}: Props): HiddenColumnChip[] {
  // Hidden-column prefs are not per table; only offer columns that exist in this one.
  return [
    ...(showRowNumbers ? [] : [{ id: '#', label: '# (row numbers)', show: onShowRowNumbers }]),
    ...allLeafColumns
      .filter((col) => hiddenColumnIds.includes(col.id))
      .map((col) => ({ id: col.id, label: col.label, show: () => onShowColumn(col.id) })),
    ...(showAddColumn ? [] : [{ id: '+', label: '+ (add column)', show: onShowAddColumn }]),
    ...(leftOutSubclassColumns > 0
      ? [{ id: 'subclass-columns', label: `${leftOutSubclassColumns} column${leftOutSubclassColumns === 1 ? '' : 's'} of subclasses`, show: onShowSubclassColumns }]
      : []),
  ];
}

function HiddenColumnsControls(props: Props) {
  const { onShowAll, onHideAllExceptTree, onOpenColumnsSetup } = props;
  const [query, setQuery] = useState('');
  const chips = hiddenColumnChips(props);
  const { items: shown, closest } = searchList(chips, query, (chip) => named(chip.label));
  const hiddenCount = chips.length;
  if (hiddenCount === 0 && !onHideAllExceptTree && !onOpenColumnsSetup) return null;
  return (
    <Popover.Root onOpenChange={(open) => { if (!open) setQuery(''); }}>
      <Popover.Trigger asChild>
        <button type="button" className="table-actions-item" title="Hidden columns: show them again">
          <EyeOff size={14} aria-hidden />
          <span>{hiddenCount > 0 ? 'Hidden columns' : 'Columns'}</span>
          {hiddenCount > 0 && <span className="table-actions-filter">{hiddenCount}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={6} collisionPadding={16} className="hidden-columns-popover">
          {hiddenCount > 5 ? (
            <SearchFilterPopup
              query={query}
              onQueryChange={setQuery}
              placeholder="Find a hidden column"
              label="Find a hidden column"
              items={shown}
              closest={closest}
              itemKey={(chip) => chip.id}
              ItemComponent={HiddenColumnFilterItem}
              context={undefined}
              onSelect={(chip) => chip.show()}
              optionClassName="show-column-button"
              className="hidden-columns-results"
              listClassName="hidden-columns-results-list"
              emptyContent={<span className="hidden-columns-empty">No hidden column matches</span>}
            />
          ) : (
            shown.map((chip) => (
              <button key={chip.id} type="button" className="show-column-button" title="Show this column" onClick={chip.show}>
                {chip.label}
              </button>
            ))
          )}
          <div className="hidden-columns-actions">
            {onOpenColumnsSetup && (
              <button type="button" className="show-all-button" onClick={onOpenColumnsSetup}>Columns setup…</button>
            )}
            {onHideAllExceptTree && (
              <button type="button" className="show-all-button" onClick={onHideAllExceptTree}>Hide all except tree</button>
            )}
            {hiddenCount > 0 && <button type="button" className="show-all-button" onClick={onShowAll}>Show all</button>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
