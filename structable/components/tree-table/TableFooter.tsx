'use client';

import SelectionStatsButton, { type SelectionSummary } from './SelectionStatsButton';
import React, { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Download, Ellipsis, History, Replace, SlidersHorizontal, Trash2, type LucideIcon } from 'lucide-react';
import JobsIndicator from '../JobsIndicator';
import { actionMatches } from '../MenuFilter';
import SearchFilterPopup, { type SearchFilterItemProps } from '../SearchFilterPopup';
import type { useJobs } from '../../hooks/useJobs';
import { MAX_CELL_LINES_OPTIONS } from './cellLines';
import type { RowClass } from '../../types/table';
import type { Column } from './columns';
import { DONE_FILTER_OPTIONS, type DoneFilter } from './useNodeCompletion';

const PER_PAGE_OPTIONS = [25, 50, 100, 250, 500, 1000];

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
  /** Find and replace in the cells shown (Ctrl+H). */
  onOpenFindReplace: () => void;
  /** About the selected cells (count, and sum / average… of numbers), when more than one is selected. */
  selectionSummary?: SelectionSummary | null;
  /** The filters in force, each removable (rows left out must never look lost). */
  filterChips?: React.ReactNode;
  /** All classes, and the ones this view allows as children of its nodes (none offered when not a node view). */
  classes: RowClass[];
  childClassIds: string[];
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
          {total.toLocaleString()} rows{paged && <span className="hidden md:inline"> — page {page} of {totalPages}</span>}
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
            <FooterSelect
              title="Rows per page"
              label="Rows per page:"
              value={perPage}
              options={PER_PAGE_OPTIONS.map((n) => ({ value: n, text: String(n) }))}
              onChange={onPerPageChange}
            />
          </>
        )}
      </span>
      <div className="table-note-actions">
        <div className="table-note-action-buttons table-note-action-buttons--desktop">
          <TableActionButtons props={props} />
        </div>
        <JobsIndicator jobs={props.jobs} actions={props.jobActions} />
        <MobileActionsMenu props={props} />
      </div>
      {hiddenRowCount > 0 && (
        <span className="text-[0.81rem] text-app-muted md:ml-4">
          {hiddenRowCount} row{hiddenRowCount !== 1 ? 's' : ''} hidden
        </span>
      )}
      <HiddenColumnsControls {...props} />
    </div>
  );
}

function TableActionButtons({ props, menuItem = false, onClose }: { props: Props; menuItem?: boolean; onClose?: () => void }) {
  const run = (action: () => void) => () => {
    if (menuItem) onClose?.();
    action();
  };
  return (
    <>
      <AiMenu
        onAiFill={props.onAiFill}
        onAiFillClasses={props.onAiFillClasses}
        menuItem={menuItem}
        onActionSelected={onClose}
      />
      <ViewSettings {...props} menuItem={menuItem} />
      <FooterAction label="Recycle bin" title="Recycle bin: deleted nodes" Icon={Trash2} menuItem={menuItem} onClick={run(props.onOpenRecycleBin)} />
      <FooterAction label="History" title="History: who changed what, and when" Icon={History} menuItem={menuItem} onClick={run(props.onOpenHistory)} />
      <FooterAction label="Find and replace" title="Find and replace (Ctrl+H)" Icon={Replace} menuItem={menuItem} onClick={run(props.onOpenFindReplace)} />
      <FooterAction label="Export" title="Export: download or copy as CSV, Markdown, OPML or text" Icon={Download} menuItem={menuItem} onClick={run(props.onOpenExport)} />
    </>
  );
}

function MobileActionsMenu({ props }: { props: Props }) {
  const [open, setOpen] = useState(false);
  const activeFilter = DONE_FILTER_OPTIONS.find((option) => option.value === props.doneFilter && option.value !== 'all');
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="mobile-table-actions-trigger" aria-label="Table actions" title="Table actions">
          <Ellipsis size={16} aria-hidden />
          <span>Actions</span>
          {activeFilter && <span className="mobile-table-actions-filter">{activeFilter.label}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={16}
          className="mobile-table-actions-popover"
          aria-label="Table actions"
        >
          <TableActionButtons props={props} menuItem onClose={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function FooterAction({ label, title, Icon, menuItem = false, onClick }: {
  label: string;
  title: string;
  Icon: LucideIcon;
  menuItem?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={menuItem ? 'mobile-table-action' : 'view-settings-button'}
      aria-label={label}
      title={title}
      onClick={onClick}
    >
      <Icon size={14} aria-hidden />
      {menuItem && <span>{label}</span>}
    </button>
  );
}

/** The AI actions behind one button, so they don't crowd the footer. */
function AiMenu({ onAiFill, onAiFillClasses, menuItem = false, onActionSelected }: Pick<Props, 'onAiFill' | 'onAiFillClasses'> & {
  menuItem?: boolean;
  onActionSelected?: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const run = (action: () => void) => () => { setOpen(false); onActionSelected?.(); action(); };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={menuItem ? 'mobile-table-action' : 'ai-fill-trigger-button'}
          title="AI actions"
          aria-label="AI actions"
        >
          {menuItem ? <><span aria-hidden>✦</span><span>AI actions</span></> : '✦ AI'}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={6} collisionPadding={16} className="ai-menu-popover" role="menu">
          <button type="button" role="menuitem" onClick={run(onAiFill)} title="Fill columns using AI">
            AI Fill columns
          </button>
          <button type="button" role="menuitem" onClick={run(onAiFillClasses)} title="Auto-assign Classes using local Ollama">
            AI Fill Classes
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Less-used view settings, behind one icon so they don't crowd the footer. */
/** View settings: which nodes show (filters) and how cells display. An active filter is named on the button. */
function ViewSettings({
  maxCellLines, onMaxCellLinesChange, doneFilter, onDoneFilterChange, classes, childClassIds,
  onChildClassIdsChange, inheritanceTreeView = false, onInheritanceTreeViewChange, menuItem = false,
}: Props & { menuItem?: boolean }) {
  const activeFilter = DONE_FILTER_OPTIONS.find((option) => option.value === doneFilter && option.value !== 'all');
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={menuItem ? 'mobile-table-action' : activeFilter ? 'view-settings-button view-settings-button--filtered' : 'view-settings-button'}
          aria-label={activeFilter ? `View settings (showing ${activeFilter.label.toLowerCase()} only)` : 'View settings'}
          title={activeFilter ? `Showing ${activeFilter.label.toLowerCase()} nodes only` : 'View settings'}
        >
          <SlidersHorizontal size={14} aria-hidden />
          {menuItem ? (
            <>
              <span>View settings</span>
              {activeFilter && <span className="mobile-table-actions-filter">{activeFilter.label}</span>}
            </>
          ) : activeFilter && <span className="view-settings-filter-label">{activeFilter.label}</span>}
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
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Which classes may be children of this view's nodes (e.g. Tasks and Milestones under a Milestone). */
function ChildClassesSection({ classes, childClassIds, onChange }: {
  classes: RowClass[];
  childClassIds: string[];
  onChange: (classIds: string[] | null) => void;
}) {
  const toggle = (classId: string) => onChange(childClassIds.includes(classId)
    ? childClassIds.filter((id) => id !== classId)
    : [...childClassIds, classId]);
  const [query, setQuery] = useState('');
  const sorted = [...classes].sort((a, b) => a.name.localeCompare(b.name));
  const shown = sorted.filter((cls) => actionMatches(cls.name, query));
  return (
    <div className="view-settings-section">
      <span className="view-settings-heading">Children may be</span>
      {classes.length > 5 && (
        <SearchFilterPopup
          query={query}
          onQueryChange={setQuery}
          placeholder="Find a class"
          label="Find a class allowed as children"
          items={shown}
          itemKey={(cls) => cls.id}
          ItemComponent={ChildClassFilterItem}
          context={{ childClassIds, toggle }}
          onSelect={(cls) => toggle(cls.id)}
          selectable={false}
          activateOnClick={false}
          listClassName="view-settings-classes"
          emptyContent={<span className="view-settings-hint">No class matches “{query}”.</span>}
        />
      )}
      {classes.length <= 5 && (
        <ul className="view-settings-classes" aria-label="Classes allowed as children">
          {shown.map((cls) => (
            <li key={cls.id}>
              <label className="view-settings-class">
                <input type="checkbox" checked={childClassIds.includes(cls.id)} onChange={() => toggle(cls.id)} />
                <span className="row-class-chip" style={{ background: cls.color ?? undefined }}>{cls.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <span className="view-settings-hint">A new child gets the first one; children without a class always show.</span>
    </div>
  );
}

type ChildClassFilterContext = { childClassIds: string[]; toggle: (classId: string) => void };

function ChildClassFilterItem({ item, context }: SearchFilterItemProps<RowClass, ChildClassFilterContext>) {
  return (
    <label className="view-settings-class">
      <input type="checkbox" checked={context.childClassIds.includes(item.id)} onChange={() => context.toggle(item.id)} />
      <span className="row-class-chip" style={{ background: item.color ?? undefined }}>{item.name}</span>
    </label>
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

function HiddenColumnsControls({
  hiddenColumnIds, allLeafColumns, showRowNumbers, onShowRowNumbers, showAddColumn, onShowAddColumn,
  onShowColumn, onShowAll, onHideAllExceptTree, onOpenColumnsSetup,
}: Props) {
  const [query, setQuery] = useState('');
  // Hidden-column prefs are not per table; only offer columns that exist in this one.
  const chips: HiddenColumnChip[] = [
    ...(showRowNumbers ? [] : [{ id: '#', label: '# (row numbers)', show: onShowRowNumbers }]),
    ...allLeafColumns
      .filter((col) => hiddenColumnIds.includes(col.id))
      .map((col) => ({ id: col.id, label: col.label, show: () => onShowColumn(col.id) })),
    ...(showAddColumn ? [] : [{ id: '+', label: '+ (add column)', show: onShowAddColumn }]),
  ];
  const shown = chips.filter((chip) => actionMatches(chip.label, query));
  const hiddenCount = chips.length;
  if (hiddenCount === 0 && !onHideAllExceptTree && !onOpenColumnsSetup) return null;
  return (
    <Popover.Root onOpenChange={(open) => { if (!open) setQuery(''); }}>
      <Popover.Trigger asChild>
        <button type="button" className="show-column-button" title="Hidden columns">
          {hiddenCount > 0
            ? <>{hiddenCount} hidden<span className="hidden md:inline"> column{hiddenCount !== 1 ? 's' : ''}</span></>
            : 'Columns'} ▾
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
