'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { InSlot, TABLE_BAR_SLOT_ID } from './tableBarSlot';
import { uniqueRows } from './tree-table/uniqueRows';
import { useFrozenColumnAxisLock } from './tree-table/useFrozenColumnAxisLock';
import { toast } from 'sonner';
import { newId } from '../utils/ids';
import { goTo } from '../services/goTo';
import { madeAt } from '../services/lastTouched';
import { nodeScope } from '../services/nodeScope';
import { getSyncClient, isRowDeletedError, peekSyncClient, SyncClient, type TableExtras } from '../services/syncClient';
import { queuedChangeText, type ChangeNames } from '../services/pendingChanges';
import { commandHint, tableCommandOf, type TableCommand } from './tree-table/tableCommands';
import { copyLink } from '../utils/copyLink';
import { sharedLink } from '../services/sharing';
import { useImageResized } from '../hooks/useImageResized';
import { withImageWidth } from '../utils/imageSize';
import type { FindNode } from '../services/nodeMentions';
import { MANUAL_ORDER_SORT, moveRowInList, planChildPlace, POSITION_FIELD, sortByPosition, type MoveDelta } from '../services/rowOrder';
import { useColumnPrefs } from '../hooks/useColumnPrefs';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useNodeClipboard } from './tree-table/useNodeClipboard';
import { useColumnVisibility } from './tree-table/useColumnVisibility';
import {
  appClipboard$, clipboardFromHtml, clipboardTitles, sameClipboardText,
} from '../services/appClipboard';
import { flagsAfter, idsAfter, remarksAfter, remarksByCell } from '../services/liveExtras';
import { localStore, type StoredSort } from '../services/localStore';
import { sortLevelOf, thenByUnder, withoutSortColumn, withThenBy, type SortDirection } from '../services/sortLevels';
import SortIndicator from './tree-table/SortIndicator';
import { cellKeyRowId, useTableSelection, type Line } from '../hooks/useTableSelection';
import { editorValue, hasFormatting, sanitizeFormatting } from '../utils/richText';
import CellEditor from './CellEditor';
import { floatOverCell, placeCellEditor } from './tree-table/cellEditorPlacement';
import { useTouchLayout } from '../hooks/useTouchLayout';
import type { MenuAnchor } from '../hooks/useClampedMenuPosition';
import { AccessScope, IfMay } from './AccessScope';
import AnchoredMenu from './AnchoredMenu';
import ContextMenu from './ContextMenu';
import AddColumnDialog, { type AddColumnPayload, type ColumnOwnerChoice } from './AddColumnDialog';
import AddRowDialog from './AddRowDialog';
import DeletedNodeAttributes from './tree-table/DeletedNodeAttributes';
import { nodeAttributeValues } from './tree-table/nodeAttributeValues';
import { newNodeAttributes } from './tree-table/newNodeAttributes';
import { requiredCheck, requiredOfNewItem, whyNotCopied, whyNotEmptied } from './tree-table/requiredValues';
import { cellTextReader } from './tree-table/referenceText';
import type { AddRowPayload, ParentChoice } from './AddRowDialog';
import ColumnDeleteConfirmDialog from './ColumnDeleteConfirmDialog';
import RowDeleteConfirmDialog from './RowDeleteConfirmDialog';
import ColumnPropertiesDialog, { type ColumnPropertiesPayload } from './ColumnPropertiesDialog';
import AiFillDialog from './AiFillDialog';
import AiFillClassesDialog from './AiFillClassesDialog';
import { useJobs } from '../hooks/useJobs';
import CellContent, { type ReferenceNode } from './CellContent';
import Slideshow, { type SlideSave } from './tree-table/Slideshow';
import ValueNote from './ValueNote';
import { useTablePresence } from './tree-table/useTablePresence';
import { cellOfKey, othersCursorsCss, type CellAt } from './tree-table/tablePresence';
import { columnOfValueNoteField, storedValueNote, valueNoteField, valueNoteOf } from '../services/valueNote';
import { slidesOf } from './tree-table/slideshowModel';
import { filtersOfSearch, keepFilterParams, showFiltersInAddress } from '../services/filterAddress';
import NodeRemarkDot from './tree-table/NodeRemarkDot';
import RatingStars, { DEFAULT_RATING_MAX, ratingMaxOf } from './RatingStars';
import BooleanCheckbox from './BooleanCheckbox';
import SyncStatus from './SyncStatus';
import { BOARD_CLASS_ID, boardHref } from '../services/boards';
import { hasValue, rowVal } from '../utils/rowVal';
import { parseTimestampInput } from '../utils/formatting';
import { useAllRowSearch } from '../hooks/useAllRowSearch';
import { useRecentSearch } from '../hooks/useRecentSearch';
import { useRowAnimations } from '../hooks/useRowAnimations';
import { ALL_ROWS, cachedTablePage, fetchTablePage, pageCount, peekTablePage } from '../services/pagedRows';
import { CLASSES_TABLE_ID, HARDCODED_CLASSES, HARDCODED_CLASS_IDS, isSetInCode } from '../services/hardcodedClasses';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import GlobalSearchDialog from './tree-table/GlobalSearchDialog';
import { cellMaxHeightStyle, DEFAULT_MAX_CELL_LINES } from './tree-table/cellLines';
import { changeRowsAnimated } from './tree-table/rowMotion';
import TableFooter from './tree-table/TableFooter';
import RowClassEditor from './RowClassEditor';
import ItemPicker, { type PickerItem, type ReferencePickerSetup } from './ItemPicker';
import type { ClassChoice } from './CreateFromSearch';
import NodeLabel from './NodeLabel';
import { remarkQuoteOn, useRemarkQuoteHighlights } from './tree-table/remarkQuotes';
import { useClosestRows } from '../hooks/useClosestRows';
import { useReferenceRows } from '../hooks/useReferenceRows';
import { whenSeen } from '../services/whenSeen';
import { linkedTitle } from '../services/access';
import { classInheritanceChildrenByParent, classesInHierarchies, classesWithSubclasses, effectiveClassIds, instancesFor } from './tree-table/classInstances';
import { expandMatrixColumns, isMatrixTypes, matrixValueOf, withMatrixValue, type MatrixCell } from './tree-table/matrix';
import { isTriangularTypes, parseTriangular } from './tree-table/triangular';
import TriangularCell from './TriangularCell';
import { outlineClipboard } from '../services/outlineText';
import { ancestorIds, applyChildEdits, applyMove, cachedAllRows, childEditsForItem, childEditsForList, childIdsOf, descendantIds, fetchAllRows, matchesInTree, peekAllRows, placeAmong, planMove, subtreeRows, subtreeView, treePickerItems as treePickerItemsFor, wholeTableRows as wholeTableRowsOf, wholeTableRowsNow } from '../services/rowTree';
import { colFilterParam, hasColumnFilter, valuesWords, withFilter, yesNoWords, type Filters } from '../utils/columnFilters';
import { filterRowsLocally, pageRowsLocally } from '../services/localRowQuery';
import { askRows } from '../services/leftOutRows';
import { showLinks } from '../services/links';
import { useLeftOutRows } from '../hooks/useLeftOutRows';
import logger from '../utils/logger';

import type { ApiCustomColumn, ApiRemark, ApiTable, CellTarget, ColumnSetting, PagedResponse, RemarkTarget, DataRow, RowClass, ViewRules } from '../types/table';
import { COLUMN_SETTING_FIELDS, COLUMNS_SCOPE, withColumnSetting, withFrozenColumn } from '../types/table';
import {
  ADD_COL_VIRTUAL_ID,
  ADD_COL_HEADER_KEY,
  ADD_COL_VIRTUAL_COLUMN,
  ROW_NUM_COL_ID,
  ROW_NUM_COLUMN,
  ROW_NUM_HEADER_KEY,
  ROW_NUM_COL_MIN_WIDTH,
  NODE_REMARK_COLUMN_ID,
  CLASSES_COL_ID,
  EFFECTIVE_CLASSES_COL_ID,
  FULL_NAME_COL_ID,
  PARENT_CHILD_FIELD_ID,
  TABLES_TABLE_ID,
  TABLES_TABLE_PATH,
  NOT_TOTALLED_COLUMNS,
  OPENABLE_TABLE_CELL_COLUMNS,
  type Column,
  CLASSES_COLUMN,
  type HeaderCell,
  type TreeRow,
  keepUnchangedTreeRows,
  columnLabel,
  rowClassIds,
  relationshipIds,
  orderColumns,
  columnLineage,
  intoGroupRefusal,
  isGroupColumn,
  groupChoicesOf,
  columnTreeMove,
  withColumnMoved,
  type GroupChoice,
  deriveColumns,
  isColumnReadOnly,
  isBooleanColumn,
  isTimestampColumn,
  isTriStateColumn,
  nextBooleanValue,
  isRatingColumn,
  columnsFromMetadata,
  getLeafColumns,
  getVisibleLeafColumns,
  getColumnDepth,
  buildHeaderRows,
  sortParam,
  isReferenceColumn,
  REFERENCE_TYPE,
  isMultiReferenceColumn,
  isNumberColumn,
  parseNumberInput,
  referenceIds,
  isFileColumn,
  isNumericColumn,
  isNumericCell,
  isSortableColumn,
} from './tree-table/columns';
import { childListWith, childRelation, ROOT_RELATION, SHORTCUT_HINTS, siblingTreeRows, type RowRelation, type TreeEdit } from './tree-table/outliner';
import { useOutliner } from './tree-table/useOutliner';
import { useNodeZoom } from './tree-table/useNodeZoom';
import { cellFormulaField, formulaOfCell } from '../services/cellFormula';
import { cellConflictField, conflictOfCell, conflictsIn, type CellConflict } from '../services/cellConflict';
import { nodeAddress, slideOfSearch } from '../services/nodeAddress';
import { useNodeTouch } from '../hooks/useNodeTouch';
import NodeBreadcrumb from './tree-table/NodeBreadcrumb';
import PivotButton from './tree-table/PivotButton';
import AddNodeButton from './tree-table/AddNodeButton';
import RowBulletButton from './tree-table/RowBulletButton';
import ClassRulesSection from './tree-table/ClassRulesSection';
import { whyNotClasses } from './tree-table/nesting';
import { arrivingUnder, nodeToBe, useNesting } from './tree-table/useNesting';
import RowAncestorPath from './tree-table/RowAncestorPath';
import ClassInstancesSummary from './tree-table/ClassInstancesSummary';
import { useAncestorPaths } from './tree-table/useAncestorPaths';
import TimerChip from './tree-table/TimerChip';
import RecycleBinDialog from './tree-table/RecycleBinDialog';
import HistoryDialog from './tree-table/HistoryDialog';
import ConflictChooser from './tree-table/ConflictChooser';
import ConflictMark from './tree-table/ConflictMark';
import type { HistoryScope } from '../services/history';
import { useNodeDeletion, type PendingDeletion } from './tree-table/useNodeDeletion';
import { doneFilterPredicate, isDone, useNodeCompletion, type DoneFilter } from './tree-table/useNodeCompletion';
import NodePropertiesDialog, { type NodeProperties } from './tree-table/NodePropertiesDialog';
import { useTimeTracking } from './tree-table/useTimeTracking';
import { formatDuration } from '../services/timeTracking';
import { badgesOfClasses, buildClassBadges, DEFAULT_CLASS_COLOR, knownClassBadges$, type ClassBadge } from './tree-table/classBadges';
import { useRowReorderDrag } from './tree-table/useRowReorderDrag';
import { useColumnTreeEdits } from './tree-table/useColumnTreeEdits';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import OutlinerToolbar from './tree-table/OutlinerToolbar';
import ShareDialog from './ShareDialog';
import ShortcutsHelpDialog from './tree-table/ShortcutsHelpDialog';
import FindReplaceDialog from './tree-table/FindReplaceDialog';
import { useFindReplace } from './tree-table/useFindReplace';
import { numberStatsTexts, selectionStats, selectionStatsText, STAT_KINDS } from './tree-table/selectionStats';
import type { SelectionSummary } from './tree-table/SelectionStatsButton';
import FilterChips, { activeFilters } from './tree-table/FilterChips';
import ColumnFilterSection from './tree-table/ColumnFilterSection';
import LeftOutRows from './tree-table/LeftOutRows';
import { TagClickContext } from './TaggedText';
import ExportDialog from './tree-table/ExportDialog';
import ImportDialog from './tree-table/ImportDialog';
import { importTargetColumns, useImportFile } from './tree-table/useImportFile';
import { useMakeColumn } from './tree-table/useMakeColumn';
import { useAiFill } from './tree-table/useAiFill';
import { useSlideshowAddress } from './tree-table/useSlideshowAddress';
import FillHandle from './tree-table/FillHandle';
import { useTableAccess } from './tree-table/useTableAccess';
import { useValueCells } from './tree-table/useValueCells';
import type { ExportInput } from '../services/exportOutline';
import { isPinned, refreshPins, togglePin, toolbarPins$, type PinLook } from '../services/toolbarPins';
import { DEFAULT_SETTINGS, settings$, updateSetting } from '../services/settings';
import { createUndoHistory } from '../services/undoHistory';
import { placeAsIn } from '../services/childPlace';
import { copiedCellsFromHtml } from '../services/cellClipboard';
import { describeFailures, isEmptyValue, ruleOptions } from '../services/validation';
import { legacyColumnRule, nodeHasRule, nodeRuleLabel, viewRule, type ViewRuleScope } from '../services/viewRules';
import { cellRuleValue, useCellRules } from './tree-table/useCellRules';
import ValidationRuleDialog, { type RuleReach } from './ValidationRuleDialog';
import ColumnOptionDialog, { type ColumnOptionEditor } from './tree-table/ColumnOptionDialog';
import { cellColor, scaleRange, scaleShade, type ColumnColors } from '../services/viewColors';
import { parseFrozenField, type ColumnOptionKey } from '../services/viewColumnOptions';
import { numberFormatter, numberFormatText, type NumberFormat } from '../services/viewFormats';
import ColumnRuleBadge from './tree-table/ColumnRuleBadge';
import RuleOptions from './tree-table/RuleOptions';
import { cellCopyText, cellEditText, imagePasteKind, parseCellFormula } from './tree-table/cellText';
import { nowShortcut } from './tree-table/insertNow';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import FileCell from './FileCell';
import { actionsForClass, type ObjectAction } from '../services/objectActions';
import { columnFormulaEvaluators, compileColumnFormulas, readsOtherRows } from '../services/columnFormulas';
import type { FormulaFieldChoice } from './FormulaField';
import MemoRow from './tree-table/MemoRow';
import AddAttributeToClassDialog from './tree-table/AddAttributeToClassDialog';
import { useItemAttributes } from './tree-table/useItemAttributes';
import { columnPropertyChanges } from './tree-table/columnProperties';
import SummaryBar from './tree-table/SummaryBar';
import TableBarMenu from './tree-table/TableBarMenu';
import { shownColumnWidth } from './tree-table/columnWidths';
import { defaultMaxCellLines, followsSyncedHidden, hiddenColumnsForDevice } from '../services/deviceViewConfig';
import type { SummaryPart, ViewSummary } from '../services/viewSummaries';
import { useSummaryResults } from './tree-table/useSummaryResults';
import MenuIcon from './MenuIcon';
import {
  ArrowDown, ArrowRight, ArrowUp, ChevronDown, ChevronRight, CircleCheck, ClipboardPaste, Columns3, Copy, CopyPlus, CornerDownRight, EyeOff, FolderInput, Funnel,
  History, Info, ListPlus, ListTree, MessageSquare, Pin, Plus, Scissors, Shapes, Share2, ShieldCheck, Split, StickyNote,
  NotebookPen, Presentation, Table2, Timer, X, Zap, ZoomIn,
  Link2, PenLine,
} from 'lucide-react';
import { boardLink, boardLinkPattern, NEW_DRAWING_NAME, newDrawing, openBoardInDialog } from '../services/boardCells';
import { columnCreateBody, newColumnFromPayload } from './tree-table/newColumn';
import { formatPx, parseCssLength } from '../utils/cssLength';
import { addFileNow, addImageFromSource, clipboardImageSources, clipboardImages, fileRefsOf, imageLink, resumePendingUploads, subscribeFileFailures, type FileRef } from '../services/fileStore';
import { type GlobalSearchInput, type GlobalSearchResult, type GlobalSearchTarget, type SearchScope, NO_NAME, rowRichTitle, rowTitle, buildGlobalSearchResults, closestGlobalSearchResults, truncateText } from './tree-table/search';
import {
  COLUMNS_SETUP_COLUMNS,
  TYPE_COL_ID,
  VISIBLE_COL_ID,
  WIDTH_COL_ID,
  applyColumnSetupCellEdit,
  fetchColumnsSetupData,
  peekColumnsSetupData,
  setupDataWithColumns,
  columnOrderAfterMove,
  setupDataWithoutColumns,
  type ColumnsSetupData,
  isColumnSetupCellEditable,
  isOwnColumnSetting,
  queryColumnsSetupRows,
} from '../services/columnsSetup';

/** Store-error toasts stay short; the full message goes to the console. */
import {
  dragSelectKeyFromTarget,
} from './tree-table/dom';
import { LoadingLabel } from './Spinner';
import { problemOf, type Problem } from '../utils/problems';
import { clearLoadProblem, showLoadProblem, showProblem, showRefusedChange, showStoreProblem } from './problemToast';
import { coloredStyle } from '../services/themeColors';

// ── Component ──────────────────────────────────────────────────────────────────

const GLOBAL_SEARCH_DEBOUNCE_MS = 250;
/**
 * Tint of the selected columns' body cells, as a style rule on their data-col: a horizontal cursor move changes
 * only this rule, not every row (which would re-render the whole table). Same looks as .row-highlight/.col-highlight.
 */
function bodyColumnHighlightCss(columnIds: Iterable<string>): string {
  const ids = [...columnIds];
  if (ids.length === 0) return '';
  const cells = `:is(${ids.map((id) => `[data-col=${JSON.stringify(id)}]`).join(',')}):not(.cell-selected)`;
  return [
    `.tree-table tbody td${cells}{background:var(--highlight)!important}`,
    `.tree-table tbody td.row-highlight${cells}{background:var(--highlight-strong)!important}`,
    `.tree-table tbody td.sticky-col${cells}{background:linear-gradient(var(--highlight),var(--highlight)),var(--surface)!important}`,
    `.tree-table tbody td.sticky-col.row-highlight${cells}{background:linear-gradient(var(--highlight-strong),var(--highlight-strong)),var(--surface-sticky)!important}`,
  ].join('\n');
}

/** Row drags scroll the table near its top and bottom edges. Made once: a new object each render would change dnd-kit's context. */
const ROW_DRAG_AUTO_SCROLL = { threshold: { x: 0, y: 0.15 } };
/** Picker choice for "Move under…" meaning no parent. */
const MOVE_TO_TOP_LEVEL = '__top_level__';
/** The "Move into" picker names this many of the nodes being moved, then "and N more". */
const MOVING_NAMES_SHOWN = 50;
/** Full Name holds whole sentences: wide enough that most fit on one or two lines. */
const FULL_NAME_DEFAULT_WIDTH = 300;
/** The "+" column's width when the columns fill the screen (otherwise it takes the spare width). */
/** The "+" (add column) column: about 3em. */
const ADD_COL_WIDTH = 48;
const CLASS_INHERITANCE_FIELDS = new Set(['part_of', 'superclasses']);

type Props = {
  tableId: string;
  searchTables: ApiTable[];
  onNavigateSearchTarget: (target: GlobalSearchTarget) => void;
  onRowClick?: (rowId: string) => void;
  /** When set (e.g. on the Classes table), rows offer "Open as table". */
  onOpenRowAsTable?: (rowId: string, title: string) => void;
  /** Open a class's own table (its instances), from a node's classes. */
  onOpenClass?: (classId: string, className: string) => void;
  searchOpenRequest?: number;
  /** Classes this view allows as children of its nodes; a new child gets the first one. */
  childClassIds?: string[];
  /** The view's classes: a new top-level node gets them (unless chosen otherwise when adding it). */
  viewClassIds?: string[];
  /** Classes of the view whose columns are added here (named): a new column becomes an attribute of one of them. */
  columnOwnerClasses?: { id: string; label: string }[];
  /** The table's name, for the browser tab (with the zoomed node's in front). */
  viewTitle?: string;
  onChildClassIdsChange?: (classIds: string[] | null) => void;
  /** The view's validation rules, by column and by row (cells breaking them are marked). */
  viewRules?: ViewRules;
  onViewRuleChange?: (scope: ViewRuleScope, targetId: string, rule: string | null) => void;
  /** The view's color rules, by column (cells are tinted by the first rule that holds). */
  columnColors?: ReadonlyMap<string, ColumnColors>;
  /** The view's number formats, by column. */
  numberFormats?: ReadonlyMap<string, NumberFormat>;
  /** Sets a column's setting in the view (color rules, number format; null removes it); without it, they can't be edited. */
  onColumnOptionChange?: (key: ColumnOptionKey, columnId: string, text: string | null) => void;
  /** The view's summaries over its rows (formulas, shown above the table). */
  summaries?: ViewSummary[];
  /** The view's pivot tables (setups by id). */
  pivots?: Record<string, string>;
  /** Sets a summary's formula or title (null removes it); without it, no summaries are shown. */
  onSummaryChange?: (summaryId: string, part: SummaryPart, value: string | null) => void;
  /** When set, renders the Columns setup TreeTable for this target table id. */
  columnsSetupForTableId?: string;
  /** Open the Columns setup view for the current table. */
  onOpenColumnsSetup?: () => void;
  /** Permanently remove a table view (the row menu is shown in the tables registry). */
  /** Asks first; answers whether it goes. */
  onDeleteTable?: (tableId: string) => boolean;
};

const NO_SUMMARIES: ViewSummary[] = [];
const NO_SORT_LEVELS: StoredSort[] = [];
const NO_ROW_IDS: ReadonlySet<string> = new Set();
const NO_COLUMN_COLORS: ReadonlyMap<string, ColumnColors> = new Map();
const NO_NUMBER_FORMATS: ReadonlyMap<string, NumberFormat> = new Map();

type ParsedEditorValue = { ok: true; value: unknown; base?: unknown; formula?: string } | { ok: false };

/** How long the cursor waits for a node it follows to show (a parent unfolding, rows arriving). */
const CURSOR_WAIT_MS = 2000;

/** Whether an editor's text is the cell's as it was (nothing typed: no change made, nothing queued or sent). */
const unchangedEdit = (committed: string, startText: string): boolean =>
  committed === (hasFormatting(startText) ? sanitizeFormatting(startText) : startText);

/** How long column events are gathered before the view's columns are read again (one read for a burst). */
const COLUMNS_REFRESH_DELAY_MS = 300;

export default function TreeTable({
  tableId, searchTables, onNavigateSearchTarget, onRowClick, onOpenRowAsTable, onOpenClass, searchOpenRequest = 0, childClassIds = [], viewClassIds = [tableId], columnOwnerClasses = [],
  onChildClassIdsChange, viewTitle, viewRules, onViewRuleChange, columnColors = NO_COLUMN_COLORS, numberFormats = NO_NUMBER_FORMATS, onColumnOptionChange, summaries = NO_SUMMARIES, pivots, onSummaryChange, columnsSetupForTableId,
  onOpenColumnsSetup, onDeleteTable,
}: Props) {
  const isColumnsSetup = Boolean(columnsSetupForTableId);
  /** What whoever uses the app may do here, with the table and with each row. */
  const access = useTableAccess(tableId);
  const setupAllRowsRef = useRef<DataRow[]>([]);
  const setupDataRef = useRef<ColumnsSetupData | null>(null);
  const targetCustomColsRef = useRef<ApiCustomColumn[]>([]);
  const targetCustomColIdsRef = useRef<Set<string>>(new Set());
  // Ready at once when this tab has shown a table before (browser Back): the view paints from RAM copies.
  const [api, setApi] = useState<SyncClient | null>(() => peekSyncClient());

  // Resume file uploads left from a previous session (the sync indicator counts them).
  useEffect(() => {
    void resumePendingUploads();
    const stopFailures = subscribeFileFailures(({ ref, sourceUrl, reason }) =>
      toast.error(`The picture "${ref.name}" could not be kept: ${sourceUrl} — ${reason}`, { duration: 15_000 }));
    return stopFailures;
  }, []);

  /** Ctrl+Z / Ctrl+Y: the user's own edits in this table, taken back and made again (as new, synced edits). */
  const undoHistory = useRef(createUndoHistory()).current;
  /** The latest rule handler (undo steps outlive the render that recorded them). */
  const onViewRuleChangeRef = useRef(onViewRuleChange);
  onViewRuleChangeRef.current = onViewRuleChange;
  const onColumnOptionChangeRef = useRef(onColumnOptionChange);
  onColumnOptionChangeRef.current = onColumnOptionChange;
  const undoOrRedo = useCallback((direction: 'undo' | 'redo') => {
    const label = direction === 'undo' ? undoHistory.undo() : undoHistory.redo();
    if (!label) {
      toast.info(direction === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.', { id: 'undo-message', duration: 2000 });
      return;
    }
    logger.info({ direction, label }, 'undo history');
    if (settings$.value.undoMessages) toast(`${direction === 'undo' ? 'Undone' : 'Redone'}: ${label}`, { id: 'undo-message', duration: 2500 });
  }, [undoHistory]);


  // ── Inline cell editing ────────────────────────────────────────────────────
  /** `stored`: what the cell held when editing started (`value` is that as text to edit). */
  type EditingCell = { rowIndex: number; rowId: string; colId: string; value: string; stored?: unknown };
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const cellEditorRef = useRef<HTMLDivElement | null>(null);
  /** Laid out for touch (a phone): the cell editor floats over everything. */
  const touchLayout = useTouchLayout();
  /** The page's top bar's place for this table's bar (breadcrumb, totals): one row instead of two; none when embedded. */
  const [tableBarSlot, setTableBarSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setTableBarSlot(document.getElementById(TABLE_BAR_SLOT_ID)), []);

  // ── Global search ──────────────────────────────────────────────────────────
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [globalSearchScope, setGlobalSearchScope] = useState<SearchScope>('all');
  /** Search was opened by typing a letter in the table (that letter is already in it). */
  const [searchOpenedByTyping, setSearchOpenedByTyping] = useState(false);
  /** Set at once by the first typed letter (before re-rendering), cleared when search closes. */
  const searchTypedRef = useRef(false);
  useEffect(() => { if (!isGlobalSearchOpen) searchTypedRef.current = false; }, [isGlobalSearchOpen]);
  const [pendingSearchTarget, setPendingSearchTarget] = useState<{ rowId: string; columnId: string | null } | null>(null);
  const [pendingSearchColumnId, setPendingSearchColumnId] = useState<string | null>(null);

  useEffect(() => {
    getSyncClient()
      .then(setApi)
      .catch((err) => showProblem('Sync init failed', err));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.altKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) return;
      e.preventDefault();
      setSearchOpenedByTyping(false);
      setIsGlobalSearchOpen(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (searchOpenRequest <= 0) return;
    setSearchOpenedByTyping(false);
    setIsGlobalSearchOpen(true);
  }, [searchOpenRequest]);

  const shownTableRef = useRef(tableId);
  useLayoutEffect(() => {
    if (shownTableRef.current === tableId) return;
    shownTableRef.current = tableId;
    liveColumnsShownRef.current = false;
    setRows([]);
    setCustomColumns([]);
    setRowClasses([]);
    setClassEditorState(null);
    setCollapsedRowIdsAtOnce(new Set());
    setRowMenu(null);
    setAddRowRelation(null);
    setTotal(0);
    setPage(1);
    setFetchProblem(null);
  }, [tableId]);

  const [flashedCells, setFlashedCells] = useState<Set<string>>(new Set());
  const flashCell = useCallback((rowId: string, colId: string) => {
    const key = `${rowId}:${colId}`;
    setFlashedCells((prev) => new Set([...prev, key]));
    setTimeout(() => setFlashedCells((prev) => { const next = new Set(prev); next.delete(key); return next; }), 600);
  }, []);

  /**
   * Fade a deleted row out locally (own delete, another client's delete, or a 410 on edit). Idempotent while it
   * fades; once gone it can be removed again (a read made before the delete reached the server may bring it back).
   */
  const removedRowIdsRef = useRef(new Set<string>());
  /** Removals already taken off the row total (a node on another page counts too, but only once). */
  const countedRemovalsRef = useRef(new Set<string>());
  const removeLocalRow = useCallback((rowId: string) => {
    if (removedRowIdsRef.current.has(rowId)) return;
    removedRowIdsRef.current.add(rowId);
    setDeletingRows((prev) => new Set([...prev, rowId]));
    setTimeout(() => {
      // Counted once: the server's echo of our own delete arrives after the row is gone (it must not count again);
      // a row on another page is not shown but still counted in the total.
      const shown = rowsRef.current.some((r) => String(r['id'] ?? '') === rowId);
      setRows((prev) => prev.filter((r) => String(r['id'] ?? '') !== rowId));
      if (shown || !countedRemovalsRef.current.has(rowId)) setTotal((t) => Math.max(0, t - 1));
      countedRemovalsRef.current.add(rowId);
      setDeletingRows((prev) => { const next = new Set(prev); next.delete(rowId); return next; });
      removedRowIdsRef.current.delete(rowId);
    }, 330);
  }, []);

  /** Whether a node made in another table is an item of this one (set below, where the classes are known). */
  const isItemHereRef = useRef<(madeInTableId: string, row: DataRow) => boolean>(() => false);
  /** Names for describing changes to the user, as of the last render (set where they are worked out, below). */
  const changeNamesRef = useRef<ChangeNames>({ node: () => undefined, columnLabel: () => undefined, tableTitle: () => undefined });
  useEffect(() => {
    if (!api) return;
    // A change the server refused is not sent again by itself: say which and why, never fail silently.
    const rejectionsSub = api.refusals$.subscribe((change) => {
      showRefusedChange(queuedChangeText(change, changeNamesRef.current), change.reason);
    });
    /**
     * The value is already on screen: our own change coming back from the server (or no change at all).
     * Nothing to update and nothing to highlight — only changes made elsewhere flash.
     */
    const alreadyShown = (rowId: string, colId: string, value: unknown) => {
      const row = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId);
      return row !== undefined && JSON.stringify(row[colId] ?? null) === JSON.stringify(value ?? null);
    };
    /** The event is about a row of this table, or about a node shown here that was changed in another view of it. */
    const isAboutRowHere = (changedTableId: string, rowId: string) => changedTableId === tableId
      || (nodeScope(changedTableId) === nodeScope(tableId) && rowsRef.current.some((row) => String(row['id'] ?? '') === rowId));
    /** Columns made, changed or deleted elsewhere: the view's columns read again, once for a burst of them. */
    let columnsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshColumnsSoon = () => {
      if (columnsRefreshTimer !== null) return;
      columnsRefreshTimer = setTimeout(() => {
        columnsRefreshTimer = null;
        setCustomColsRetryKey((key) => key + 1);
      }, COLUMNS_REFRESH_DELAY_MS);
    };
    const readAgainQuietly = (reason: string) => {
      logger.info({ tableId }, `${reason}: reading the table again`);
      quietRefreshRef.current = true;
      for (const readAgain of [setRetryKey, setCustomColsRetryKey, setBootstrapRetryKey, setRowClassesRetryKey]) readAgain((key) => key + 1);
    };
    const sub = api.events$.subscribe((ev) => {
      if ('custom_col' in ev) refreshColumnsSoon();
      // Made here: the server has it now, with the columns its classes give it.
      if ('row_created' in ev && ev.row_created.table_id === TABLES_TABLE_ID && ev.row_created.row_id === tableId) readAgainQuietly('the server has it now');
      // A row created on another device (or tab) of this table, or an item of its classes (or their subclasses) made
      // in another one: show it unless it is already here.
      if ('row_created' in ev && ev.row_created.row
        && (ev.row_created.table_id === tableId || isItemHereRef.current(ev.row_created.table_id, ev.row_created.row as DataRow))) {
        const created = ev.row_created.row as DataRow;
        const isNew = (rows: DataRow[]) => !rows.some((row) => String(row['id'] ?? '') === ev.row_created.row_id);
        // Counted once: a row made here was counted when it was added (its echo finds it already here).
        if (isNew(rowsRef.current)) setTotal((count) => count + 1);
        // The answer on its way may lack it, and nothing lays it over that one (it was made in another table).
        if (loadingRef.current && ev.row_created.table_id !== tableId) readAgainAfterRef.current = true;
        setRows((prev) => (isNew(prev) ? [...prev, created] : prev));
      }
      if ('store_error' in ev) {
        // Full text to the console; the toast stays readable (divergence messages can list many ids).
        logger.error({ method: ev.store_error.method, message: ev.store_error.message }, 'store error');
        showStoreProblem(ev.store_error.method, ev.store_error.message);
      }
      if ('row_class' in ev && ev.row_class.data.table_id === 'classes') {
        const cls = ev.row_class.data;
        setRowClasses((prev) => ev.row_class.kind === 1
          ? prev.filter((candidate) => candidate.id !== cls.id)
          : [...prev.filter((candidate) => candidate.id !== cls.id), {
              id: cls.id,
              table_id: cls.table_id,
              name: cls.name,
              color: cls.color || null,
            }],
        );
      }
      if ('many_to_many' in ev && isAboutRowHere(ev.many_to_many.data.table_id, ev.many_to_many.data.row_id) && ev.many_to_many.data.field_id === CLASSES_COL_ID) {
        const assignment = ev.many_to_many.data;
        if (alreadyShown(assignment.row_id, CLASSES_COL_ID, assignment.item_ids)) return;
        setRows((prev) => prev.map((row) =>
          String(row['id'] ?? '') === assignment.row_id
            ? { ...row, [CLASSES_COL_ID]: assignment.item_ids }
            : row,
        ));
        flashCell(assignment.row_id, CLASSES_COL_ID);
      }
      if ('many_to_many' in ev && isAboutRowHere(ev.many_to_many.data.table_id, ev.many_to_many.data.row_id) && ev.many_to_many.data.field_id === PARENT_CHILD_FIELD_ID) {
        const assignment = ev.many_to_many.data;
        if (alreadyShown(assignment.row_id, PARENT_CHILD_FIELD_ID, assignment.item_ids)) return;
        setRows((prev) => prev.map((row) =>
          String(row['id'] ?? '') === assignment.row_id
            ? { ...row, [PARENT_CHILD_FIELD_ID]: assignment.item_ids }
            : row,
        ));
        flashCell(assignment.row_id, PARENT_CHILD_FIELD_ID);
      }
      if ('matrix_cell' in ev && isAboutRowHere(ev.matrix_cell.table_id, ev.matrix_cell.row_id)) {
        const { row_id, col_id, instance_id, value } = ev.matrix_cell;
        const current = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === row_id)?.[col_id];
        const shown = current && typeof current === 'object' ? (current as Record<string, unknown>)[instance_id] : undefined;
        if (JSON.stringify(shown ?? null) === JSON.stringify(value ?? null)) return;
        const cell: MatrixCell = { columnId: col_id, instanceId: instance_id, valueType: 'text' };
        setRows((prev) => prev.map((row) => (String(row['id'] ?? '') === row_id ? withMatrixValue(row, cell, value) : row)));
        flashCell(row_id, `${col_id}__${instance_id}`);
        return;
      }
      if ('cell_value' in ev && isAboutRowHere(ev.cell_value.table_id, ev.cell_value.row_id)) {
        const { row_id, col_id, value } = ev.cell_value;
        if (alreadyShown(row_id, col_id, value)) return;
        // The key the server computed for our own move: the page already shows that order.
        if (col_id === POSITION_FIELD && ownPlacementsRef.current.delete(row_id)) {
          setRows((prev) => prev.map((row) => (String(row['id'] ?? '') === row_id ? { ...row, [POSITION_FIELD]: value } : row)));
          return;
        }
        setRows((prev) => {
          const next = prev.map((row) => String(row['id'] ?? '') === row_id ? { ...row, [col_id]: value } : row);
          return col_id === POSITION_FIELD && isManualOrderRef.current ? sortByPosition(next) : next;
        });
        flashCell(row_id, col_id);
      }
      if ('cell_value' in ev && ev.cell_value.table_id === CLASSES_TABLE_ID) {
        // What a class says about its items (its rules, icon…), wherever it was changed.
        const { row_id: classId, col_id, value } = ev.cell_value;
        setClassDataRows((prev) => prev.map((row) => (String(row['id'] ?? '') === classId ? { ...row, [col_id]: value } : row)));
      }
      if ('cell_value' in ev && ev.cell_value.table_id === COLUMNS_SCOPE && ev.cell_value.col_id in COLUMN_SETTING_FIELDS) {
        // A column's setting (its name, type, formula…) written here or on another device.
        const { row_id: columnId, col_id, value } = ev.cell_value;
        const setting = col_id as ColumnSetting;
        setCustomColumns((prev) => {
          const column = prev.find((candidate) => candidate.id === columnId);
          if (!column) return prev;
          const updated = withColumnSetting(column, setting, value);
          const field = COLUMN_SETTING_FIELDS[setting];
          if (JSON.stringify(updated[field] ?? null) === JSON.stringify(column[field] ?? null)) return prev;
          return prev.map((candidate) => (candidate.id === columnId ? updated : candidate));
        });
      }
      if ('cell_value' in ev && ev.cell_value.table_id === TABLES_TABLE_ID && ev.cell_value.row_id === tableId) {
        const [frozenId, isFrozen] = [parseFrozenField(ev.cell_value.col_id), ev.cell_value.value === true];
        if (frozenId) setCustomColumns((prev) => withFrozenColumn(prev, frozenId, isFrozen));
      }
      if ('row_deleted' in ev && isAboutRowHere(ev.row_deleted.table_id, ev.row_deleted.row_id)) {
        removeLocalRow(ev.row_deleted.row_id);
      }
      if ('flag' in ev) setCellFlags((prev) => flagsAfter(prev, ev.flag));
      if ('remark' in ev) setCellRemarks((prev) => remarksAfter(prev, ev.remark));
      if ('hidden_row' in ev) setHiddenRowIds((prev) => new Set(idsAfter([...prev], ev.hidden_row.kind, ev.hidden_row.data.row_id)));
      // Hidden attributes are this device's own list once it has one; the synced list is its fallback.
      if ('hidden_col' in ev && !isColumnsSetup && followsSyncedHidden(localStore.getDeviceHiddenColumns(tableId))) {
        setHiddenColumns((prev) => idsAfter(prev, ev.hidden_col.kind, ev.hidden_col.data.column_id));
      }
    });
    // What other devices changed while the live stream was down never arrived, and what may be seen here may be
    // less now (a node's access taken away, not only the table's): all that is shown is read again in place, so
    // rows, remarks and flags that are no longer shared go. (readAgain$ also fires when changes were missed, or a read was.)
    const missed = api.readAgain$.pipe(whenSeen()).subscribe(() => readAgainQuietly('access changed, or changes may have been missed'));
    return () => {
      sub.unsubscribe();
      missed.unsubscribe();
      rejectionsSub.unsubscribe();
      if (columnsRefreshTimer !== null) clearTimeout(columnsRefreshTimer);
    };
  }, [api, tableId, isColumnsSetup, flashCell, removeLocalRow]);

  // ── Repo data ──────────────────────────────────────────────────────────────
  const [rows, setRowsAsIs] = useState<DataRow[]>([]);
  /** Every update of the rows keeps each node once (see uniqueRows). */
  const setRows = useCallback((update: React.SetStateAction<DataRow[]>) => {
    setRowsAsIs((prev) => uniqueRows(typeof update === 'function' ? update(prev) : update));
  }, []);
  /** Node the view is zoomed into (null = the virtual root: the whole table) and the path down to it. */
  const { zoomRowId, zoomTo } = useNodeZoom(tableId);
  /** Whether nodes may be added to what is shown: under the zoomed node, else at the top level. */
  const mayAddHere = access.mayAdd([zoomRowId ?? null]);
  const zoomedNode = zoomRowId ? rows.find((row) => String(row['id'] ?? '') === zoomRowId) : undefined;
  const [zoomPath, setZoomPath] = useState<DataRow[]>([]);
  /** Nodes that don't match the filters, shown (muted) as they lead to some that do. */
  const [leadingRowIds, setLeadingRowIds] = useState<ReadonlySet<string>>(NO_ROW_IDS);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  /** The rows on screen are this device's copy, being refreshed (no "Loading…" over them). */
  const [showingCopy, setShowingCopy] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(true);
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  /** The next row read replaces what is on screen without "Loading…" (it already shows the result). */
  const quietRefreshRef = useRef(false);
  /** Something came during a read that its answer may lack: the rows are read once more after it. */
  const readAgainAfterRef = useRef(false);
  const bootstrappingRef = useRef(bootstrapping);
  bootstrappingRef.current = bootstrapping;
  /** The server's columns are on screen (an offline copy must not replace them). */
  const liveColumnsShownRef = useRef(false);
  /** Why the last read of the rows failed; kept while it is tried again, so the message does not blink. */
  const [fetchProblem, setFetchProblem] = useState<Problem | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [bootstrapRetryKey, setBootstrapRetryKey] = useState(0);
  const [customColsRetryKey, setCustomColsRetryKey] = useState(0);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const fetchRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bootstrapRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const customColsRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Column prefs (widths + order + groups) ────────────────────────────────
  const {
    columnWidths, setColumnWidths,
    columnOrder,
    reorderColumns,
    moveColumnsToLeftEdge,
    restoreColumnOrder,
    insertColumnAfter,
  } = useColumnPrefs(tableId);
  const wrapperRef = useRef<HTMLDivElement>(null);
  useFrozenColumnAxisLock(wrapperRef);

  // ── Column state ───────────────────────────────────────────────────────────
  const [showRowNumbers, setShowRowNumbers] = useState(
    () => localStore.getShowRowNumbers(tableId) ?? true,
  );
  const [wantsAddColumn, setShowAddColumn] = useState(
    () => localStore.getShowAddColumn(tableId) ?? !isColumnsSetup,
  );
  const showAddColumn = wantsAddColumn && access.may('edit');
  const [hiddenColumns, setHiddenColumns] = useState<string[]>(
    () => (isColumnsSetup ? [] : localStore.getDeviceHiddenColumns(tableId) ?? []),
  );
  const hiddenColumnsRef = useRef(hiddenColumns);
  hiddenColumnsRef.current = hiddenColumns;
  /** Hiding/showing an attribute here writes this device's list, not the synced one. */
  const persistDeviceHidden = useCallback((ids: string[], hidden: boolean) => {
    const base = localStore.getDeviceHiddenColumns(tableId) ?? hiddenColumnsRef.current;
    const next = hidden
      ? [...base, ...ids.filter((id) => !base.includes(id))]
      : base.filter((id) => !ids.includes(id));
    localStore.setDeviceHiddenColumns(tableId, next);
  }, [tableId]);
  const [customColumns, setCustomColumns] = useState<ApiCustomColumn[]>(
    () => (isColumnsSetup ? COLUMNS_SETUP_COLUMNS : []),
  );
  const customColumnsRef = useRef(customColumns);
  customColumnsRef.current = customColumns;

  // ── Drag-to-reorder / drag-to-group state ─────────────────────────────────
  const dragColRef = useRef<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [dragGroupTarget, setDragGroupTarget] = useState<string | null>(null);

  // ── Inline group-label editing ─────────────────────────────────────────────
  const [editingGroupLabel, setEditingGroupLabel] = useState<Record<string, string>>({});

  // ── Hidden rows (optimistic local set) ────────────────────────────────────
  const [hiddenRowIds, setHiddenRowIds] = useState<Set<string>>(new Set());

  // ── Row classes ────────────────────────────────────────────────────────────
  const [rowClasses, setRowClasses] = useState<RowClass[]>([]);
  const [classDataRows, setClassDataRows] = useState<DataRow[]>([]);
  type ClassEditorState = { rowId: string; anchor: { top: number; left: number } };
  const [classEditorState, setClassEditorState] = useState<ClassEditorState | null>(null);
  const changeChildClassIds = onChildClassIdsChange && ((classIds: string[] | null) => {
    onChildClassIdsChange(classIds);
    setRetryKey((key) => key + 1);
  });
  type ReferenceEditorState = { rowIndex: number; rowId: string; colId: string; anchor: { top: number; left: number } };
  const [referenceEditor, setReferenceEditor] = useState<ReferenceEditorState | null>(null);
  /** The list of nodes a reference column's filter keeps, open under its menu. */
  const [referenceFilter, setReferenceFilter] = useState<{ colId: string; anchor: { top: number; left: number } } | null>(null);
  const [referenceTargetTables, setReferenceTargetTables] = useState<ApiTable[]>([]);
  const [rowClassesRetryKey, setRowClassesRetryKey] = useState(0);
  const rowClassesRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Tree row state ─────────────────────────────────────────────────────────
  const [collapsedRowIds, setCollapsedRowIdsAtOnce] = useState<Set<string>>(new Set());
  const [inheritanceTreeView, setInheritanceTreeView] = useState(
    () => tableId === CLASSES_TABLE_ID && localStore.getInheritanceTreeView(tableId),
  );
  useEffect(() => {
    setInheritanceTreeView(tableId === CLASSES_TABLE_ID && localStore.getInheritanceTreeView(tableId));
  }, [tableId]);
  const changeInheritanceTreeView = (enabled: boolean) => {
    setInheritanceTreeView(enabled);
    localStore.setInheritanceTreeView(tableId, enabled);
  };
  /** Collapses / expands nodes, folding their rows smoothly (Workflowy-like). */
  const setCollapsedRowIds: typeof setCollapsedRowIdsAtOnce = (update) => {
    prepareFold();
    setCollapsedRowIdsAtOnce(update);
  };
  /** All / not done / done nodes (per table, per device). */
  const [doneFilter, setDoneFilterState] = useState<DoneFilter>(() => localStore.getDoneFilter(tableId));
  useEffect(() => { setDoneFilterState(localStore.getDoneFilter(tableId)); }, [tableId]);
  const setDoneFilter = (filter: DoneFilter) => {
    setDoneFilterState(filter);
    localStore.setDoneFilter(tableId, filter);
  };
  /** Node menu: `rowIds` = every node it acts on (several when opened on a multi-row selection). */
  const [rowMenu, setRowMenu] = useState<{ rowId: string; rowIds?: string[]; anchor: MenuAnchor } | null>(null);
  /** "Move under…" picker; allRows = every row of the table (null while loading). */
  /** Nodes being shared (Share dialog). */
  const [shareRowIds, setShareRowIds] = useState<string[] | null>(null);
  /** Saved columns being shared (same dialog, column-node scope). */
  const [shareColumnId, setShareColumnId] = useState<string | null>(null);
  /** The open history: of the table, a node, or a cell (with its subject in words). */
  const [historyView, setHistoryView] = useState<{ scope: HistoryScope; subject: string } | null>(null);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);
  const [findReplaceOpen, setFindReplaceOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  /** The slideshow open: from which node, of which nodes (null: all shown). */
  const [slideshow, setSlideshow] = useState<{ startId: string | null; rowIds: string[] | null } | null>(null);
  /**
   * The slideshow owns the address while open (its ?slide=): the cursor's cell does not write it then, nor while the
   * address names a slide (an effect of an earlier render may come after the slideshow pushed its entry).
   */
  const slideshowOpenRef = useRef(false);
  slideshowOpenRef.current = slideshow !== null;
  useDocumentTitle(zoomedNode && rowTitle(zoomedNode), slideshow ? `${viewTitle} - Slideshow` : viewTitle);
  const [importOpen, setImportOpen] = useState(false);
  /**
   * The node picker (searchable, whole table): `move` the nodes `rowIds` into the picked node, or `add-child`:
   * put the picked existing node under `rowIds[0]` too (it then shows in both places).
   */
  const [moveRowState, setMoveRowState] = useState<{
    purpose: 'move' | 'add-child'; rowIds: string[]; anchor: { top: number; left: number }; allRows: DataRow[] | null;
  } | null>(null);
  const [addRowRelation, setAddRowRelation] = useState<RowRelation | null>(null);

  // ── Column menu state ──────────────────────────────────────────────────────
  const [openMenuColumn, setOpenMenuColumn] = useState<string | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ top: number; left: number } | null>(null);
  const closeColumnMenu = useCallback(() => {
    setOpenMenuColumn(null);
    setMenuAnchor(null);
  }, []);
  const [headerMenuMode, setHeaderMenuMode] = useState<'menu' | 'flag' | 'note' | 'comment'>('menu');
  // ── Add-column / add-row dialogs ──────────────────────────────────────────
  const [addColAfter, setAddColAfter] = useState<string | null>(null);
  /** The new column's name to start with (typed in search, then "New column"). */
  const [addColInitialName, setAddColInitialName] = useState('');
  useEffect(() => { if (addColAfter === null) setAddColInitialName(''); }, [addColAfter]);
  /** The group a new column starts under in the Add column dialog (Add child on a group column). */
  const [addColGroupId, setAddColGroupId] = useState<string | null>(null);
  const [showAddRowDialog, setShowAddRowDialog] = useState(false);
  /** Right-click menu of the '#' header. */
  const [rowNumberHeaderMenu, setRowNumberHeaderMenu] = useState<MenuAnchor | null>(null);
  const [addColumnMenu, setAddColumnMenu] = useState<MenuAnchor | null>(null);
  /** Node whose Properties dialog is open. */
  const [propertiesRowId, setPropertiesRowId] = useState<string | null>(null);
  // Opening a node is touching it (When Last Touched, the recently used): zoomed into, its properties, a cell of it edited.
  useNodeTouch(tableId, zoomRowId);
  useNodeTouch(tableId, propertiesRowId);
  useNodeTouch(tableId, editingCell?.rowId);
  /** The Add-row dialog lets the user pick the parent (view root or an ancestor) instead of a fixed relation. */
  const [addRowChoosesParent, setAddRowChoosesParent] = useState(false);
  /** The name the Add-row dialog starts with (what was searched for). */
  const [addRowInitialName, setAddRowInitialName] = useState('');
  /** Closes the Add-row dialog, forgetting where its node was to go and the name it started with. */
  const closeAddRowDialog = useCallback(() => {
    setShowAddRowDialog(false);
    setAddRowRelation(null);
    setAddRowChoosesParent(false);
    setAddRowInitialName('');
  }, []);
  /** `values`: cells holding a value in the column (null while the whole table is being counted). */
  type PendingDelete = { colId: string; label: string; notes: number; comments: number; flags: number; values: number | null };
  const [pendingDeleteCol, setPendingDeleteCol] = useState<PendingDelete | null>(null);
  /** Columns setup: the target table's columns waiting for the user's confirmation to be deleted. */
  const [pendingSetupDelete, setPendingSetupDelete] = useState<{ ids: string[]; labels: string[] } | null>(null);
  const [deletingCols, setDeletingCols] = useState<Set<string>>(new Set());
  const [deletingRows, setDeletingRows] = useState<Set<string>>(new Set());
  const [propertiesCol, setPropertiesCol] = useState<ApiCustomColumn | null>(null);
  const [showAiFill, setShowAiFill] = useState(false);
  const [showAiFillClasses, setShowAiFillClasses] = useState(false);
  const { jobs, actions: jobActions } = useJobs();

  // ── Sort & filter ──────────────────────────────────────────────────────────
  const [sort, setSort] = useState<{ col: string; dir: 'asc' | 'desc'; colType?: string }>(
    () => localStore.getSort(tableId) ?? { ...MANUAL_ORDER_SORT },
  );
  /** The address's filters (a shared link, a reload) win; without any, this device's last filters of the table. */
  const startingFilters = (): Filters =>
    (typeof window === 'undefined' ? null : filtersOfSearch(window.location.search)) ?? localStore.getFilters(tableId);
  const [filters, setFilters] = useState<Filters>(startingFilters);
  const filtersTableRef = useRef(tableId);
  const isFiltered = Object.keys(filters).length > 0;

  // ── Cell remarks (unified notes + comments) ───────────────────────────────
  const [cellRemarks, setCellRemarks] = useState<Record<string, ApiRemark[]>>({});
  const [cellFlags, setCellFlags] = useState<Record<string, string>>({});

  // ── Cell menu state ────────────────────────────────────────────────────────
  const [cellMenu, setCellMenu] = useState<{ anchor: { top: number; left: number }; targets: CellTarget[]; focusOnOpen?: boolean; returnFocusKey?: string | null; remarkOnly?: boolean } | null>(null);
  const [cellMenuMode, setCellMenuMode] = useState<'menu' | 'note' | 'comment' | 'flag'>('menu');
  const [draftText, setDraftText] = useState('');

  /** Typed in the open cell editor since it opened (not saved until the edit is committed or cancelled). */
  const [editorTyped, setEditorTyped] = useState(false);
  useEffect(() => {
    setEditorTyped(false);
    if (!editingCell) return;
    const onInput = (event: Event) => {
      if (cellEditorRef.current?.contains(event.target as Node)) setEditorTyped(true);
    };
    document.addEventListener('input', onInput, true);
    return () => document.removeEventListener('input', onInput, true);
  }, [editingCell?.rowId, editingCell?.colId]); // eslint-disable-line react-hooks/exhaustive-deps
  const isRemarkMode = (mode: string) => mode === 'note' || mode === 'comment';
  const remarkDraftOpen = draftText.trim() !== ''
    && ((cellMenu !== null && isRemarkMode(cellMenuMode)) || (openMenuColumn !== null && isRemarkMode(headerMenuMode)));
  /** Typed text not committed (a cell edit, a note or comment): leaving the page asks first (SyncStatus). */
  const hasUnsavedInput = (editorTyped && editingCell !== null) || remarkDraftOpen;

  const resizingRef = useRef<{ id: string; startX: number; startWidth: number } | null>(null);
  const pendingFocusColRef = useRef<string | null>(null);
  const [perPage, setPerPage] = useState(() => localStore.getPerPage(tableId) ?? 50);
  const [maxCellLines, setMaxCellLines] = useState(() => localStore.getMaxCellLines(tableId) ?? defaultMaxCellLines(touchLayout, DEFAULT_MAX_CELL_LINES));

  const isManualOrder = sort.col === MANUAL_ORDER_SORT.col && sort.dir === MANUAL_ORDER_SORT.dir;
  /** The sort's further levels ("then by", services/sortLevels.ts); none in manual order. */
  const [storedThenBy, setThenBy] = useState<StoredSort[]>(() => localStore.getThenBy(tableId));
  const thenBy = useMemo(() => (isManualOrder ? NO_SORT_LEVELS : thenByUnder(sort, storedThenBy, () => true)), [isManualOrder, sort, storedThenBy]);
  /** The levels as the loading effect follows them (a new array each time would reload). */
  const thenByKey = thenBy.map((level) => `${level.col}:${level.dir}`).join(',');
  useEffect(() => { localStore.setThenBy(tableId, storedThenBy); }, [tableId, storedThenBy]);
  // Back to manual order: the levels go too (a later sort starts afresh).
  useEffect(() => { if (isManualOrder) setThenBy((prev) => (prev.length > 0 ? [] : prev)); }, [isManualOrder]);
  const isManualOrderRef = useRef(isManualOrder);
  isManualOrderRef.current = isManualOrder;
  const appSettings = useBehaviorSubject(settings$, DEFAULT_SETTINGS);
  const wholeOutlineSetting = appSettings.wholeOutline;
  /**
   * The unzoomed table as one whole outline (every node, each under its parent) rather than pages of rows that
   * cut the tree apart: in manual order without filters, when the setting allows. Sorted or filtered: pages.
   */
  const wholeOutline = wholeOutlineSetting && !isColumnsSetup && isManualOrder && !isFiltered;

  // ── Persist view prefs (sort/filters/per-page/row-numbers) per table ──────
  useEffect(() => { localStore.setSort(tableId, sort); }, [tableId, sort]);
  useEffect(() => {
    if (filtersTableRef.current !== tableId) {
      filtersTableRef.current = tableId;
      setFilters(startingFilters());
      return;
    }
    localStore.setFilters(tableId, filters);
    showFiltersInAddress(filters);
  }, [tableId, filters]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back / Forward (cells, zooms) never change the filters by surprise: the address is made to name them again.
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  useEffect(() => {
    const onPopState = () => showFiltersInAddress(filtersRef.current);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  useEffect(() => { localStore.setPerPage(tableId, perPage); }, [tableId, perPage]);
  useEffect(() => { localStore.setMaxCellLines(tableId, maxCellLines); }, [tableId, maxCellLines]);
  useEffect(() => { localStore.setShowRowNumbers(tableId, showRowNumbers); }, [tableId, showRowNumbers]);
  useEffect(() => { localStore.setShowAddColumn(tableId, wantsAddColumn); }, [tableId, wantsAddColumn]);

  // ── Bootstrap: load flags, hidden columns, hidden rows, remarks ───────────
  const showTableExtras = ({ flags, hiddenColumns: hiddenColsData, hiddenRows, remarks }: TableExtras) => {
    const flagMap: Record<string, string> = {};
    flags.forEach((f) => { flagMap[f.key] = f.color; });
    if (!isColumnsSetup) setHiddenColumns(hiddenColumnsForDevice(localStore.getDeviceHiddenColumns(tableId), hiddenColsData.map((c) => c.column_id)));
    setCellFlags(flagMap);
    setHiddenRowIds(new Set(hiddenRows.map((r) => r.row_id)));
    setCellRemarks(remarksByCell(remarks));
  };

  // A view opened again: this tab's copies before the first paint (hidden columns must not flash in).
  useLayoutEffect(() => {
    const extras = api?.peekTableExtras();
    if (extras) showTableExtras(extras);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useEffect(() => {
    if (!api) return;
    const doBootstrap = async () => {
      try {
        const [flags, hiddenColumns, hiddenRows, remarks] = await Promise.all([
          api.fetchFlags(),
          api.fetchHiddenColumns(),
          api.fetchHiddenRows(),
          api.fetchRemarks(),
        ]);
        showTableExtras({ flags, hiddenColumns, hiddenRows, remarks });
        setBootstrapping(false);
      } catch (err) {
        showLoadProblem('Could not load remarks', err, 'bootstrap-error');
        bootstrapRetryTimerRef.current = setTimeout(() => {
          bootstrapRetryTimerRef.current = null;
          setBootstrapRetryKey((k) => k + 1);
        }, 1_000);
      }
    };
    doBootstrap();
    return () => {
      if (bootstrapRetryTimerRef.current !== null) { clearTimeout(bootstrapRetryTimerRef.current); bootstrapRetryTimerRef.current = null; }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, bootstrapRetryKey]);

  /** `total`: how many rows there are in all (that match the filters); `leading`: those shown only as they lead to one. */
  type ViewRows = { rows: DataRow[]; total: number; zoomPath: DataRow[]; leading?: ReadonlySet<string> };
  /**
   * Zoomed view: the node's whole subtree plus its ancestors (null when the node is gone). Filtered: of the subtree
   * the nodes that match, in their places in it.
   */
  const zoomedView = (allRows: DataRow[], nodeId: string, columns: ApiCustomColumn[]): ViewRows | null => {
    const view = subtreeView(allRows, nodeId);
    if (!view) return null;
    const under = view.rows.slice(view.path.length);
    const matching = isFiltered ? filterRowsLocally(under, pageQuery(columns), columns) : null;
    if (!matching) return { rows: view.rows, total: under.length, zoomPath: view.path };
    const shown = matchesInTree(under, matching);
    return { rows: [...view.path, ...shown.rows], total: matching.length, zoomPath: view.path, leading: shown.leading };
  };
  const pagedView = (payload: PagedResponse): ViewRows => ({ rows: payload.data, total: payload.total, zoomPath: [] });
  /** Whole outline: every row, top-level nodes in their manual order. */
  const wholeOutlineView = (allRows: DataRow[]): ViewRows => ({ rows: sortByPosition(allRows), total: allRows.length, zoomPath: [] });
  /** The view built from every row of the table: zoomed, or the whole outline. */
  const allRowsView = (allRows: DataRow[], columns: ApiCustomColumn[]): ViewRows | null =>
    (zoomRowId ? zoomedView(allRows, zoomRowId, columns) : wholeOutlineView(allRows));
  const showViewRows = (view: ViewRows) => {
    setRows(view.rows);
    setTotal(view.total);
    setZoomPath(view.zoomPath);
    setLeadingRowIds(view.leading ?? NO_ROW_IDS);
  };
  /** Sort and filters of the paged view, as query params. */
  const pageQuery = (columns: ApiCustomColumn[]) => {
    const params = new URLSearchParams({ sort: sortParam(sort, columns, thenBy) });
    Object.entries(filters).forEach(([k, v]) => params.set(k, v));
    return params;
  };
  /** The same with the page to show, for `rowCount` rows sorted and filtered here. */
  const localPageQuery = (columns: ApiCustomColumn[], rowCount: number) => {
    const params = pageQuery(columns);
    params.set('page', String(page));
    params.set('per_page', String(perPage === ALL_ROWS ? Math.max(1, rowCount) : perPage));
    return params;
  };
  const rememberSetup = (setup: ColumnsSetupData) => {
    setupDataRef.current = setup;
    setupAllRowsRef.current = setup.rows;
    targetCustomColsRef.current = setup.customColumns;
    targetCustomColIdsRef.current = setup.customColIds;
  };
  const setupView = (setup: ColumnsSetupData): ViewRows => {
    rememberSetup(setup);
    return pagedView(queryColumnsSetupRows(setup.rows, localPageQuery(customColumnsRef.current, setup.rows.length)));
  };
  /** This view from this tab's RAM copies, synchronously (undefined when it was not shown before). */
  const peekViewRows = (client: SyncClient): ViewRows | undefined => {
    if (columnsSetupForTableId) {
      const setup = peekColumnsSetupData(client, columnsSetupForTableId, setupDataRef.current);
      return setup && setupView(setup);
    }
    const columns = client.peekCustomColumns(tableId) ?? customColumnsRef.current;
    if (zoomRowId || wholeOutline) {
      const allRows = peekAllRows(client, tableId);
      return (allRows && allRowsView(allRows, columns)) ?? undefined;
    }
    const payload = peekTablePage((params) => client.peekDataRows(tableId, params), pageQuery(columns), page, perPage)
      ?? localTablePage(peekAllRows(client, tableId), columns);
    return payload && pagedView(payload);
  };
  /** This page worked out from the whole table kept here (a filter or sort not asked before): shown at once. */
  const localTablePage = (allRows: DataRow[] | undefined, columns: ApiCustomColumn[]): PagedResponse | undefined => {
    if (!allRows) return undefined;
    const params = localPageQuery(columns, allRows.length);
    const matching = filterRowsLocally(allRows, params, columns);
    return matching ? pageRowsLocally(matching, params) : undefined;
  };
  /** This view from this device's copies (RAM, else IndexedDB) — for a fresh page load. */
  const cachedViewRows = async (client: SyncClient): Promise<ViewRows | undefined> => {
    if (isColumnsSetup) return undefined;
    const columns = await client.cachedCustomColumns(tableId) ?? customColumnsRef.current;
    if (zoomRowId || wholeOutline) {
      const allRows = await cachedAllRows(client, tableId);
      return (allRows && allRowsView(allRows, columns)) ?? undefined;
    }
    const payload = await cachedTablePage((params) => client.cachedDataRows(tableId, params), pageQuery(columns), page, perPage)
      ?? localTablePage(await cachedAllRows(client, tableId), columns);
    return payload && pagedView(payload);
  };

  /** The server's rows are on screen. */
  const handleRowsRead = () => {
    setLoading(false);
    setShowingCopy(false);
    setFetchProblem(null);
    clearLoadProblem();
    if (!readAgainAfterRef.current) return;
    readAgainAfterRef.current = false;
    quietRefreshRef.current = true;
    setRetryKey((key) => key + 1);
  };

  /** Zoomed view (the node's whole subtree plus its ancestors, never in pages) or the whole outline: every row of the table. */
  const loadAllRowsView = (signal: AbortSignal, elapsedMs: () => number) => {
    if (!api) return;
    // Filters need the columns' types; a page just opened may not have them yet.
    const columnsPromise = isFiltered && !isColumnsSetup ? api.peekCustomColumns(tableId) ?? api.fetchCustomColumns(tableId) : undefined;
    const rowsPromise = columnsSetupForTableId
      ? fetchColumnsSetupData(api, columnsSetupForTableId).then((setup) => {
          rememberSetup(setup);
          return setup.rows;
        })
      : fetchAllRows(api, tableId);
    Promise.all([rowsPromise, columnsPromise])
      .then(([allRows, columns = customColumnsRef.current]) => {
        if (signal.aborted) return;
        const view = allRowsView(allRows, columns);
        logger.info({ tableId, rows: allRows.length, zoomed: Boolean(zoomRowId), ms: elapsedMs() }, 'view: every row from the server');
        if (!view) {
          // Not among what they are given by name: with its link it may be there.
          if (zoomRowId && showLinks([zoomRowId])) {
            quietRefreshRef.current = true;
            setRetryKey((key) => key + 1);
            return;
          }
          toast.info('That node is not here (any more), or it is not shared with you; showing the whole table.');
          zoomTo(null, { replace: true });
          return;
        }
        showViewRows(view);
        handleRowsRead();
      })
      .catch((err: unknown) => {
        if (signal.aborted) return;
        setFetchProblem(problemOf(err));
        showLoadProblem(zoomRowId ? 'Could not load the node' : 'Could not load the rows', err, 'fetch-data-rows-error');
        // Retry forever, like the paged load.
        fetchRetryTimerRef.current = setTimeout(() => {
          fetchRetryTimerRef.current = null;
          setRetryKey((k) => k + 1);
        }, 1_000);
      });
  };

  // ── Fetch data rows (with abort to prevent race conditions) ───────────────
  // A layout effect: a view shown before in this tab (browser Back) paints from its RAM copy, never empty.
  useLayoutEffect(() => {
    if (!api) return;
    fetchAbortRef.current?.abort();
    if (fetchRetryTimerRef.current !== null) { clearTimeout(fetchRetryTimerRef.current); fetchRetryTimerRef.current = null; }
    const aborter = new AbortController();
    fetchAbortRef.current = aborter;

    setLoading(true);
    const started = performance.now();
    const elapsedMs = () => Math.round(performance.now() - started);
    const quiet = quietRefreshRef.current;
    quietRefreshRef.current = false;
    // Quiet: the rows on screen are newer than any copy (e.g. re-sorted here after a reorder).
    const copy = quiet ? undefined : peekViewRows(api);
    if (copy) showViewRows(copy);
    setShowingCopy(Boolean(copy) || quiet);
    if (copy) logger.info({ tableId, rows: copy.rows.length }, 'view: shown from this tab’s copy (RAM)');
    if (!copy && !quiet && !isColumnsSetup) {
      // Fresh page load: the copy on this device (IndexedDB) while the server answers — only whole (rows with
      // their columns and hidden columns), never rows laid out with the wrong columns that then jump.
      Promise.all([cachedViewRows(api), api.cachedCustomColumns(tableId), api.cachedTableExtras()])
        .then(([cached, columns, extras]) => {
          if (!cached || !columns || !extras) return;
          if (aborter.signal.aborted || fetchAbortRef.current !== aborter || !loadingRef.current) return;
          if (!liveColumnsShownRef.current) setCustomColumns(columns);
          if (bootstrappingRef.current) showTableExtras(extras);
          showViewRows(cached);
          setShowingCopy(true);
          logger.info({ tableId, rows: cached.rows.length, ms: elapsedMs() }, 'view: shown from this device’s copy (IndexedDB)');
        })
        .catch((error: unknown) => logger.warn({ error: String(error), tableId }, 'could not read the offline copy of the view'));
    }
    if (zoomRowId) {
      // Breadcrumb and already-loaded children show at once; the full subtree (every page) replaces them.
      if (!copy) setZoomPath(subtreeView(rows, zoomRowId)?.path ?? []);
      loadAllRowsView(aborter.signal, elapsedMs);
      return () => aborter.abort();
    }
    if (!copy && !quiet) setZoomPath([]);
    if (wholeOutline) {
      loadAllRowsView(aborter.signal, elapsedMs);
      return () => aborter.abort();
    }
    const loadPage = columnsSetupForTableId
      ? fetchColumnsSetupData(api, columnsSetupForTableId).then((setup) => {
          rememberSetup(setup);
          return queryColumnsSetupRows(setup.rows, localPageQuery(customColumnsRef.current, setup.rows.length));
        })
      : fetchTablePage(
          (chunkParams) => {
            aborter.signal.throwIfAborted(); // the view changed: no further pages of this one
            return api.fetchDataRows(tableId, chunkParams, aborter.signal);
          },
          (chunkParams) => api.peekDataRows(tableId, chunkParams),
          pageQuery(customColumnsRef.current), page, perPage,
        );
    loadPage
      .then((payload: PagedResponse) => {
        if (aborter.signal.aborted) return;
        logger.info({ tableId, rows: payload.data.length, ms: elapsedMs() }, 'view: rows from the server');
        showViewRows(pagedView(payload));
        handleRowsRead();
        if (payload.errors?.length) {
          toast.error(
            `Data discrepancy detected:\n${payload.errors.join('\n')}`,
            { id: 'data-discrepancy', duration: 10000 },
          );
        }
        const first = payload.data[0];
        if (first) logger.debug({ stars_diff: first['stars_diff'], stars_diff_6h: (first['stars_diff'] as Record<string, unknown>)?.['6h'] }, 'first row stars_diff');
      })
      .catch((err: Error) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setFetchProblem(problemOf(err));
        showLoadProblem('Could not load the rows', err, 'fetch-data-rows-error');
        // Keep loading=true so ↓ indicator stays on; retry forever
        fetchRetryTimerRef.current = setTimeout(() => {
          fetchRetryTimerRef.current = null;
          setRetryKey((k) => k + 1);
        }, 1_000);
      });

    return () => {
      aborter.abort();
      if (fetchRetryTimerRef.current !== null) { clearTimeout(fetchRetryTimerRef.current); fetchRetryTimerRef.current = null; }
    };
  }, [page, perPage, sort, thenByKey, filters, api, tableId, retryKey, zoomRowId, wholeOutline]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Fetch row classes ──────────────────────────────────────────────────────
  useLayoutEffect(() => {
    if (!api || tableId === 'tables') return;
    const classes = api.peekRowClasses('classes');
    if (classes) setRowClasses(classes);
    const classRows = peekAllRows(api, CLASSES_TABLE_ID);
    if (classRows) setClassDataRows(classRows);
  }, [api, tableId]);

  useEffect(() => {
    if (!api || tableId === 'tables') return;
    let active = true;
    api.fetchRowClasses('classes')
      .then((classes) => { if (active) setRowClasses(classes); })
      .catch((err: unknown) => {
        if (!active) return;
        showLoadProblem('Could not load row classes', err, 'fetch-row-classes-error');
        rowClassesRetryTimerRef.current = setTimeout(() => {
          rowClassesRetryTimerRef.current = null;
          setRowClassesRetryKey((key) => key + 1);
        }, 1_000);
      });
    // Fetch full data rows for tree structure (parent-child) used by the class picker.
    fetchAllRows(api, CLASSES_TABLE_ID)
      .then((classRows) => { if (active) setClassDataRows(classRows); })
      // Not shown: the copy on this device, or the flat list of classes, stays in use.
      .catch((err: unknown) => logger.warn({ err }, 'could not load the classes tree'));
    return () => {
      active = false;
      if (rowClassesRetryTimerRef.current !== null) {
        clearTimeout(rowClassesRetryTimerRef.current);
        rowClassesRetryTimerRef.current = null;
      }
    };
  }, [api, tableId, rowClassesRetryKey]);

  // ── Fetch custom columns ───────────────────────────────────────────────────
  useLayoutEffect(() => {
    if (isColumnsSetup) {
      setCustomColumns(COLUMNS_SETUP_COLUMNS);
      return;
    }
    const copy = api?.peekCustomColumns(tableId);
    if (copy) setCustomColumns(copy);
  }, [api, tableId, isColumnsSetup]);

  useEffect(() => {
    if (!api || isColumnsSetup) return;
    let active = true;
    api.fetchCustomColumns(tableId)
      .then((cols) => {
        if (!active) return;
        logger.debug({ count: cols.length, stars_diff: cols.filter((c) => c.id.startsWith('stars_diff')) }, 'custom columns loaded');
        logger.debug(cols.reduce<Record<string, unknown>>((acc, c) => { acc[c.id] = { title: c.title, source_path: c.source_path, parent_ids: c.parent_ids, types: c.types }; return acc; }, {}), 'column metadata');
        liveColumnsShownRef.current = true;
        setCustomColumns(cols);
      })
      .catch((err: unknown) => {
        if (!active) return;
        showLoadProblem('Could not load custom columns', err, 'fetch-custom-cols-error');
        // Retry forever
        customColsRetryTimerRef.current = setTimeout(() => {
          customColsRetryTimerRef.current = null;
          setCustomColsRetryKey((k) => k + 1);
        }, 1_000);
      });
    return () => {
      active = false;
      if (customColsRetryTimerRef.current !== null) { clearTimeout(customColsRetryTimerRef.current); customColsRetryTimerRef.current = null; }
    };
  }, [api, tableId, customColsRetryKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Reset column menu modes when it closes ─────────────────────────────────
  useEffect(() => { setHeaderMenuMode('menu'); }, [openMenuColumn]);

  // ── Reference & matrix columns: rows of the tables they choose nodes from ──
  const { rowsByTable: referenceRows, settledTables: referenceSettled, addRow: addReferenceRow } = useReferenceRows(
    api,
    useMemo(() => customColumns
      .filter((cc) => cc.ref_table_id && (cc.types?.includes(REFERENCE_TYPE) || isMatrixTypes(cc.types)))
      .map((cc) => cc.ref_table_id!), [customColumns]),
  );

  // ── Column geometry ────────────────────────────────────────────────────────
  /** The columns shown: the server sends every column the view may have; subclasses' ones only when the setting says so. */
  const showSubclassColumns = appSettings.subclassColumns;
  const shownCustomColumns = useMemo(
    () => (showSubclassColumns ? customColumns : customColumns.filter((column) => (column.class_distance ?? 0) >= 0)),
    [customColumns, showSubclassColumns],
  );
  /** Without column metadata the columns come from the first row; with it, rows do not matter (edits keep columns). */
  const columnsSampleRow = customColumns.length > 0 ? null : rows[0] ?? null;
  const columns = useMemo<Column[]>(() => {
    const dataColumns = expandMatrixColumns(
      customColumns.length > 0
        ? columnsFromMetadata(shownCustomColumns)
        : (columnsSampleRow ? deriveColumns(columnsSampleRow) : []),
      (column) => instancesFor(column, referenceRows, classDataRows),
      rowTitle,
    );
    const labelInheritanceColumns = (items: Column[]): Column[] => items.map((column) => ({
      ...column,
      ...(tableId === CLASSES_TABLE_ID && column.id === 'part_of'
        ? { label: 'Part of (inherits from)' }
        : {}),
      ...(column.subColumns ? { subColumns: labelInheritanceColumns(column.subColumns) } : {}),
    }));
    const labeledColumns = labelInheritanceColumns(dataColumns);
    // Relations and the manual-order key are structure, not columns to edit.
    const userDataColumns = labeledColumns.filter((col) => col.id !== PARENT_CHILD_FIELD_ID && col.id !== POSITION_FIELD);
    const result = (tableId === TABLES_TABLE_ID || isColumnsSetup)
      ? userDataColumns.filter((col) => col.id !== CLASSES_COL_ID)
      : [...userDataColumns.filter((col) => col.id !== CLASSES_COL_ID), CLASSES_COLUMN];
    let flat = orderColumns(result, columnOrder);
    // Columns placed left of the name column stay in view with it (frozen), so the tree never scrolls past them.
    const treeIndex = flat.findIndex((col) => col.id === FULL_NAME_COL_ID);
    if (treeIndex > 0) flat = flat.map((col, index) => (index < treeIndex ? { ...col, isFrozen: true, leftOfTree: true } : col));
    flat = [...flat.filter((col) => col.isFrozen), ...flat.filter((col) => !col.isFrozen)];
    return flat;
  }, [columnsSampleRow, customColumns, shownCustomColumns, columnOrder, tableId, referenceRows, classDataRows]);

  useEffect(() => {
    if (columns.length === 0) return;
    setColumnWidths((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const col of columns) {
        if (!(col.id in next)) { next[col.id] = col.id === FULL_NAME_COL_ID ? FULL_NAME_DEFAULT_WIDTH : col.width ?? 120; changed = true; }
      }
      return changed ? next : prev;
    });
  }, [columns, setColumnWidths]);

  const hiddenSet = useMemo(() => new Set(hiddenColumns), [hiddenColumns]);

  const allLeafColumns = useMemo(() => getLeafColumns(columns), [columns]);
  // A sort on a column this table does not have (e.g. kept from another table's default) sorts nothing: back to
  // manual order, the outline's own. Only once the server's columns are in, never on a stale copy.
  useEffect(() => {
    if (!liveColumnsShownRef.current || sort.col === POSITION_FIELD) return;
    if (allLeafColumns.some((col) => col.id === sort.col)) return;
    logger.info({ tableId, sortCol: sort.col }, 'sort column not in this table; manual order instead');
    setSort({ ...MANUAL_ORDER_SORT });
  }, [allLeafColumns]); // eslint-disable-line react-hooks/exhaustive-deps
  // Likewise a "then by" level on a column this table does not have: dropped.
  useEffect(() => {
    if (!liveColumnsShownRef.current) return;
    const kept = thenByUnder(sort, storedThenBy, (col) => allLeafColumns.some((column) => column.id === col));
    if (kept.length === storedThenBy.length) return;
    logger.info({ tableId, dropped: storedThenBy.length - kept.length }, 'then-by sort column not in this table; dropped');
    setThenBy(kept);
  }, [allLeafColumns]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Fields a formula can read: this table's columns (not matrix cells, which are per node), by name. */
  const formulaFields = useMemo<FormulaFieldChoice[]>(
    () => allLeafColumns.filter((col) => !col.matrix && col.id !== CLASSES_COL_ID).map((col) => ({ id: col.id, label: col.label })),
    [allLeafColumns],
  );
  const visibleLeafColumns = useMemo(
    () => allLeafColumns.filter((c) => !hiddenSet.has(c.id)),
    [allLeafColumns, hiddenSet],
  );
  /** The column with the tree's controls (indent, expand, node handle): the name column, wherever it is placed. */
  const treeColumnId = visibleLeafColumns.find((col) => col.id === FULL_NAME_COL_ID)?.id ?? visibleLeafColumns[0]?.id;
  /**
   * Columns the cursor and selection move through: '#' (row numbers, when shown) first, then the data columns.
   * '#' behaves like any column (click, Shift/Ctrl-click, arrows, menus); selecting its cell means the whole row.
   */
  const selectableColumns = useMemo(
    () => (showRowNumbers ? [ROW_NUM_COLUMN, ...visibleLeafColumns] : visibleLeafColumns),
    [showRowNumbers, visibleLeafColumns],
  );
  const treeChildIdsByParent = useMemo(() => {
    const visibleRows = rows.filter((row) => {
      const rowId = String(row['id'] ?? '');
      return rowId && !hiddenRowIds.has(rowId);
    });
    const rowById = new Map(visibleRows.map((row) => [String(row['id'] ?? ''), row]));
    const childrenByParent = new Map<string, string[]>();

    if (tableId === CLASSES_TABLE_ID && inheritanceTreeView) {
      for (const [parentId, childIds] of classInheritanceChildrenByParent(visibleRows)) {
        const visibleChildIds = childIds.filter((childId) => childId !== parentId && rowById.has(parentId) && rowById.has(childId));
        if (visibleChildIds.length > 0) childrenByParent.set(parentId, visibleChildIds);
      }
      return childrenByParent;
    }

    for (const row of visibleRows) {
      const parentId = String(row['id'] ?? '');
      const childIds = relationshipIds(row, PARENT_CHILD_FIELD_ID)
        .filter((childId) => childId !== parentId && rowById.has(childId));
      if (childIds.length === 0) continue;
      childrenByParent.set(parentId, childIds);
    }

    return childrenByParent;
  }, [hiddenRowIds, inheritanceTreeView, rows, tableId]);

  const previousTreeRowsRef = useRef<TreeRow[]>([]);
  const treeRows = useMemo<TreeRow[]>(() => keepUnchangedTreeRows(previousTreeRowsRef.current, (() => {
    const visibleRows = rows.filter((row) => {
      const rowId = String(row['id'] ?? '');
      return rowId && !hiddenRowIds.has(rowId);
    });
    const rowById = new Map(visibleRows.map((row) => [String(row['id'] ?? ''), row]));
    const parentsByChild = new Map<string, Set<string>>();

    for (const [parentId, childIds] of treeChildIdsByParent) {
      for (const childId of childIds) {
        const parents = parentsByChild.get(childId) ?? new Set<string>();
        parents.add(parentId);
        parentsByChild.set(childId, parents);
      }
    }

    const result: TreeRow[] = [];
    const shownByDoneFilter = doneFilterPredicate(doneFilter, rowById, treeChildIdsByParent);
    const pushRow = (row: DataRow, depth: number, parentId: string | null, branch: Set<string>, parentPathKey = '') => {
      const rowId = String(row['id'] ?? '');
      if (!rowId || branch.has(rowId)) return;
      if (shownByDoneFilter && !shownByDoneFilter(rowId)) return;
      const childIds = treeChildIdsByParent.get(rowId) ?? [];
      const isExpanded = !collapsedRowIds.has(rowId);
      const pathKey = parentPathKey ? `${parentPathKey}/${rowId}` : rowId;
      result.push({
        row,
        rowId,
        pathKey,
        depth,
        parentId,
        childIds,
        hasChildren: childIds.length > 0,
        isExpanded,
      });
      if (!isExpanded) return;
      const nextBranch = new Set(branch);
      nextBranch.add(rowId);
      for (const childId of childIds) {
        const child = rowById.get(childId);
        if (child) pushRow(child, depth + 1, rowId, nextBranch, pathKey);
      }
    };

    if (zoomRowId) {
      // Zoomed: the node is the view root (shown in the breadcrumb); its children are the top level.
      for (const childId of treeChildIdsByParent.get(zoomRowId) ?? []) {
        const child = rowById.get(childId);
        if (child) pushRow(child, 0, zoomRowId, new Set([zoomRowId]));
      }
      return result;
    }
    const roots = visibleRows.filter((row) => !parentsByChild.has(String(row['id'] ?? '')));
    const rowsToRender = roots.length > 0 ? roots : visibleRows;
    rowsToRender.forEach((row) => pushRow(row, 0, null, new Set()));
    return result;
  })()), [collapsedRowIds, doneFilter, hiddenRowIds, rows, treeChildIdsByParent, zoomRowId]);
  previousTreeRowsRef.current = treeRows;
  /** Flat tables skip the expand-toggle spacer, which only keeps toggles aligned in trees (and costs a phone 24px per row). */
  const anyRowHasChildren = useMemo(() => treeRows.some((treeRow) => treeRow.hasChildren), [treeRows]);
  const { tbodyRef, tbodyKey, prepareFold } = useRowAnimations(useMemo(() => treeRows.map((treeRow) => treeRow.pathKey), [treeRows]));
  /** Latest tree rows for deferred callbacks (e.g. re-selecting a row after it moved). */
  /** Latest rows for event handlers (which outlive renders). */
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const treeRowsRef = useRef(treeRows);
  treeRowsRef.current = treeRows;
  /**
   * Nodes shown without their parents (filter and search matches, a child whose parent is on another page) show
   * where they are in the table: their ancestors above their names.
   */
  const topLevelRowIds = useMemo(() => treeRows.filter((treeRow) => treeRow.depth === 0).map((treeRow) => treeRow.rowId), [treeRows]);
  const ancestorPathOf = useAncestorPaths(
    isColumnsSetup ? null : api, tableId, rows, topLevelRowIds,
    !zoomRowId && !wholeOutline && (isFiltered || total > rows.length),
  );
  /** The row the address points to (#rowId--colId), while it is not among those shown. */
  const [linkedRowId, setLinkedRowId] = useState<string | null>(null);
  /** Every row this view would show without its filters, when this tab has them all. */
  const unfilteredRowsHere = (): DataRow[] | undefined => {
    const all = isColumnsSetup ? setupAllRowsRef.current : api ? peekAllRows(api, tableId) : undefined;
    return all && zoomRowId ? subtreeRows(all, [zoomRowId]).nodes.slice(1) : all;
  };
  const leftOutRows = useLeftOutRows({
    viewKey: `${tableId}/${zoomRowId ?? ''}`, filters, total, linkedRowId, loading, showingCopy,
    ask: api && askRows(unfilteredRowsHere, customColumns, (params) => api.fetchDataRows(tableId, params)),
  });
  const ancestorPathKey = (rowId: string) => (ancestorPathOf.get(rowId) ?? []).map((row) => `${String(row['id'] ?? '')}:${rowRichTitle(row)}`).join('/');

  // ── Class picker items: tree-ordered PickerItem[] from /t/classes ──────────
  /** How each class shows on node handles (icon, else initial in its colour). */
  const classBadgeById = useMemo(() => buildClassBadges(rowClasses, classDataRows), [rowClasses, classDataRows]);
  /** "1h 05m tracked" for a node's handle tooltip; undefined when nothing was tracked. */
  const trackedLabel = (rowId: string): string | undefined => {
    const seconds = timeTracking.trackedSeconds(rowId);
    return seconds > 0 ? `${formatDuration(seconds)} tracked` : undefined;
  };

  // Parts outside the table (the top bar's pins) show class icons as they are now.
  useEffect(() => { if (classBadgeById.size > 0) knownClassBadges$.next(classBadgeById); }, [classBadgeById]);
  const classIdsBadges = (classIds: string[]): ClassBadge[] => badgesOfClasses(classBadgeById, classIds);
  const rowClassBadges = (row: DataRow): ClassBadge[] => classIdsBadges(rowClassIds(row));
  /** A node as a picker item: shown as everywhere else (class icons, name with its formatting). */
  const nodePickerLook = (row: DataRow): PickerItem['node'] => ({ badges: rowClassBadges(row), richLabel: rowRichTitle(row) });
  /** The nodes as a tree to pick from (`excluded` left out, `disabled` shown greyed with the reason). */
  const nodePickerItems = (allRows: DataRow[], excluded: Set<string>, disabled?: ReadonlyMap<string, string>): PickerItem[] => {
    const rowById = new Map(allRows.map((row) => [String(row['id'] ?? ''), row]));
    return treePickerItemsFor(allRows, excluded, rowTitle, disabled)
      .map((item) => ({ ...item, node: nodePickerLook(rowById.get(item.id) ?? {}) }));
  };
  const isTableItem = (rowId: string) => rowClassIds(rows.find((row) => String(row['id'] ?? '') === rowId)).includes(TABLES_TABLE_ID);

  const treePickerItems = useMemo((): PickerItem[] => {
    const hardcodedItems: PickerItem[] = HARDCODED_CLASSES.map((cls) => ({
      id: cls.id,
      label: cls.name,
      color: cls.color,
      parentId: cls.superclassIds[0] ?? null,
    }));
    const classMap = new Map([
      ...hardcodedItems.map((item) => [item.id, { id: item.id, name: item.label, color: item.color }] as const),
      ...rowClasses.map((cls) => [cls.id, cls] as const),
    ]);
    if (classDataRows.length === 0) {
      const knownIds = new Set(hardcodedItems.map((item) => item.id));
      return [
        ...hardcodedItems.map((item) => ({ ...item, parentId: null })),
        ...rowClasses
          .filter((cls) => !knownIds.has(cls.id))
          .map((cls) => ({ id: cls.id, label: cls.name, color: cls.color, parentId: null })),
      ];
    }
    const rowById = new Map(classDataRows.map((row) => [String(row['id'] ?? ''), row]));
    const childrenByParent = new Map<string, string[]>();
    const childSet = new Set<string>();
    for (const row of classDataRows) {
      const parentId = String(row['id'] ?? '');
      const childIds = relationshipIds(row, PARENT_CHILD_FIELD_ID)
        .filter((id) => id !== parentId && rowById.has(id));
      if (childIds.length > 0) {
        childrenByParent.set(parentId, childIds);
        childIds.forEach((id) => childSet.add(id));
      }
    }
    const result: PickerItem[] = [];
    const addRow = (row: DataRow, depth: number, branch: Set<string>, parentId: string | null) => {
      const id = String(row['id'] ?? '');
      if (!id || branch.has(id)) return;
      const cls = classMap.get(id);
      const label = cls?.name ?? String(row['full_name'] ?? id);
      const color = cls?.color ?? null;
      result.push({ id, label, color, depth, parentId });
      const nextBranch = new Set(branch);
      nextBranch.add(id);
      for (const childId of childrenByParent.get(id) ?? []) {
        const child = rowById.get(childId);
        if (child) addRow(child, depth + 1, nextBranch, id);
      }
    };
    const roots = classDataRows.filter((row) => !childSet.has(String(row['id'] ?? '')));
    roots.forEach((row) => addRow(row, 0, new Set(), null));
    const includedIds = new Set(result.map((item) => item.id));
    for (const item of [
      ...hardcodedItems,
      ...rowClasses.map((cls) => ({ id: cls.id, label: cls.name, color: cls.color, parentId: null })),
    ]) {
      if (!includedIds.has(item.id)) result.push({ ...item, parentId: null });
    }
    return result;
  }, [classDataRows, rowClasses]);

  // After a new column is added, move selection to it on the current row.
  useEffect(() => {
    const colId = pendingFocusColRef.current;
    if (!colId) return;
    const colIdx = selectableColumns.findIndex((c) => c.id === colId);
    if (colIdx < 0) return;
    pendingFocusColRef.current = null;
    const rowIndex = cursorPos && cursorPos.row >= 0 ? cursorPos.row : 0;
    if (treeRows.length === 0) return;
    const key = cellKey(rowIndex, colId);
    setSelectedKeys([key]);
    setCursorPos({ row: rowIndex, col: colIdx });
  }, [visibleLeafColumns, treeRows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const rowNumColWidth = useMemo(() => {
    const digits = String(Math.max(treeRows.length, 1)).length;
    return Math.max(ROW_NUM_COL_MIN_WIDTH, digits * 9 + 12);
  }, [treeRows.length]);

  /**
   * Columns keep the widths they are given ('#' just fits the largest row number), the "+" column too (3em): the
   * table then ends after it. While "+" is hidden, what is left of the screen goes to the tree column.
   */
  const spareWidthColumnId = showAddColumn ? null : treeColumnId;
  /** A column's drawn width: on touch layouts never below a readable floor (columnWidths.ts). */
  const drawnColumnWidth = useCallback(
    (col: { id: string; width?: number }) => shownColumnWidth(columnWidths[col.id] ?? col.width ?? 120, col.id === treeColumnId, touchLayout),
    [columnWidths, treeColumnId, touchLayout],
  );
  const tableWidth = useMemo(() => {
    const columnsWidth = visibleLeafColumns.reduce(
      (sum, col) => sum + (deletingCols.has(col.id) ? 0 : drawnColumnWidth(col)),
      (showRowNumbers ? rowNumColWidth : 0) + (showAddColumn ? ADD_COL_WIDTH : 0),
    );
    return showAddColumn ? `${columnsWidth}px` : `max(${columnsWidth}px, 100%)`;
  }, [visibleLeafColumns, deletingCols, drawnColumnWidth, showRowNumbers, rowNumColWidth, showAddColumn]);

  const frozenLeftByColumn = useMemo(() => {
    let left = showRowNumbers ? rowNumColWidth : 0;
    const map = new Map<string, number>();
    for (const col of visibleLeafColumns) {
      if (!col.isFrozen) continue;
      map.set(col.id, left);
      left += drawnColumnWidth(col);
    }
    return map;
  }, [visibleLeafColumns, drawnColumnWidth, showRowNumbers, rowNumColWidth]);
  const headerRows = useMemo(
    () => buildHeaderRows(columns, getColumnDepth(columns), hiddenSet),
    [columns, hiddenSet],
  );
  const [headerRowTops, setHeaderRowTops] = useState<number[]>([]);

  useEffect(() => {
    const rows = Array.from(wrapperRef.current?.querySelectorAll<HTMLTableRowElement>('thead tr') ?? []);
    if (rows.length === 0) {
      setHeaderRowTops([]);
      return;
    }

    const measure = () => {
      let nextTop = 0;
      const next = rows.map((row) => {
        const top = nextTop;
        nextTop += row.getBoundingClientRect().height;
        return top;
      });

      setHeaderRowTops((prev) =>
        prev.length === next.length && prev.every((top, index) => Math.abs(top - next[index]) < 0.5)
          ? prev
          : next,
      );
    };

    measure();
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(measure)
      : null;
    rows.forEach((row) => resizeObserver?.observe(row));
    window.addEventListener('resize', measure);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [headerRows]);

  const resizerTargetByColumn = useMemo(() => {
    const map = new Map<string, string>();
    function traverse(col: Column) {
      const leaves = getVisibleLeafColumns(col, hiddenSet);
      if (leaves.length > 0) map.set(col.id, leaves[leaves.length - 1].id);
      col.subColumns?.forEach(traverse);
    }
    columns.forEach(traverse);
    return map;
  }, [columns, hiddenSet]);

  const leafHeaderKey = useMemo(() => {
    const map = new Map<string, string>();
    headerRows.forEach((row) =>
      row.forEach(({ column, depth }) => {
        if (!column.subColumns?.length && !map.has(column.id))
          map.set(column.id, `header:${column.id}:${depth}`);
      }),
    );
    return map;
  }, [headerRows]);

  // Include the virtual add-column column after all rendered leaf columns ('#' first: see selectableColumns).
  const allColumnsForSelection = useMemo(
    () => (showAddColumn ? [...selectableColumns, ADD_COL_VIRTUAL_COLUMN] : selectableColumns),
    [selectableColumns, showAddColumn],
  );
  const leafHeaderKeyWithVirtual = useMemo(
    () => new Map([...leafHeaderKey, [ADD_COL_VIRTUAL_ID, ADD_COL_HEADER_KEY], [ROW_NUM_COL_ID, ROW_NUM_HEADER_KEY]]),
    [leafHeaderKey],
  );

  /** Stable ids of the displayed rows (tree paths), in display order: what selection keys refer to. */
  const treeRowIds = useMemo(() => treeRows.map((treeRow) => treeRow.pathKey), [treeRows]);
  const rowIndexById = useMemo(() => new Map(treeRowIds.map((id, index) => [id, index])), [treeRowIds]);

  const {
    selectedKeys, setSelectedKeys,
    cursorPos, setCursorPos,
    selectedSet, selectedRows, selectedCols,
    addRowIsSelected,
    selectKey: selectKeyHook, moveCursor, selectBlock, selectLine: selectLineHook, collapseToCursor,
    beginDrag, extendDrag, endDrag,
    cursorToKey: cursorToKeyFn,
  } = useTableSelection(allColumnsForSelection, leafHeaderKeyWithVirtual, treeRowIds, mayAddHere);

  /** Top-down path (inside the view) to the node under the cursor, for the breadcrumb. */
  const cursorPathKey = cursorPos && cursorPos.row >= 0 ? treeRows[cursorPos.row]?.pathKey : undefined;
  const selectedPath = useMemo<DataRow[]>(() => {
    if (!cursorPathKey) return [];
    const rowByPathKey = new Map(treeRows.map((treeRow) => [treeRow.pathKey, treeRow.row]));
    const ids = cursorPathKey.split('/');
    return ids
      .map((_id, index) => rowByPathKey.get(ids.slice(0, index + 1).join('/')))
      .filter((row): row is DataRow => Boolean(row));
  }, [cursorPathKey, treeRows]);

  /** Key of a body cell at a row position (keys hold the row's stable id, so they survive row changes). */
  const cellKey = useCallback((rowIndex: number, colId: string) => `cell:${treeRows[rowIndex]?.pathKey ?? ''}:${colId}`, [treeRows]);
  /** Current row position of a `cell:` key, or -1 when that row is not displayed. */
  const rowIndexOfKey = useCallback((key: string): number => {
    const rowId = cellKeyRowId(key);
    return rowId === null ? -1 : rowIndexById.get(rowId) ?? -1;
  }, [rowIndexById]);

  const selectKey = useCallback((key: string, multi: boolean, shift?: boolean) => {
    selectKeyHook(key, multi, shift);
    wrapperRef.current?.focus({ preventScroll: true });
  }, [selectKeyHook]);
  /** A column header or a '#' cell clicked: its whole column or row is selected (as in Google Sheets). */
  const selectLine = useCallback((key: string, line: Line, multi: boolean, shift?: boolean) => {
    selectLineHook(key, line, selectableColumns.length - 1, multi, shift);
    wrapperRef.current?.focus({ preventScroll: true });
  }, [selectLineHook, selectableColumns.length]);

  const columnFormulas = useMemo(() => compileColumnFormulas(customColumns), [customColumns]);
  /** The rows formulas reading other rows see (null when none does: then a change of one row re-renders only it). */
  const formulaRows = useMemo(() => {
    if (![...columnFormulas.values()].some(readsOtherRows)) return null;
    // Nodes on other pages too, when this tab holds the whole table.
    return (api && wholeTableRowsNow(api, tableId, rows)) || rows;
  }, [columnFormulas, api, tableId, rows]);
  const compiledExprs = useMemo(() => columnFormulaEvaluators(columnFormulas, formulaRows), [columnFormulas, formulaRows]);

  const itemAttributes = useItemAttributes({
    api: isColumnsSetup ? null : api, viewId: tableId, viewClassIds, classRows: classDataRows, customColumns, setCustomColumns, rowsRef, undoHistory,
  });
  const { hasAttribute, lacksAttribute } = itemAttributes;
  /** What may be under what, by the classes' rules. */
  const classRules = useNesting({
    api: isColumnsSetup ? null : api, classRows: classDataRows, setClassRows: setClassDataRows, rowClasses, rowsRef, treeRows,
    topClassIds: viewClassIds, childClassIds, showChildClasses: changeChildClassIds, undoHistory,
  });
  const { nesting, allowUnder } = classRules;
  const nestedClassIds = classRules.newClassIds;
  /** Classes a new node gets unless chosen otherwise: the view's, or for a child the first of its child classes that fits there (none in the tables registry). */
  const newNodeClassIds = useCallback((parentIds: readonly string[]): string[] => {
    if (tableId === TABLES_TABLE_ID) return [];
    return nestedClassIds(parentIds.map((id) => rowsRef.current.find((row) => String(row['id'] ?? '') === id) ?? {}));
  }, [tableId, nestedClassIds]);
  const ruleRowTitle = useCallback((rowId: string) => {
    const found = treeRows.find((treeRow) => treeRow.rowId === rowId);
    return found ? rowTitle(found.row) : rowId;
  }, [treeRows]);
  const cellRules = useCellRules(viewRules, compiledExprs, treeRows, visibleLeafColumns, ruleRowTitle, hasAttribute);
  const summaryResults = useSummaryResults(rows, hiddenRowIds, allLeafColumns, compiledExprs);
  /** Column or row whose validation rule is being edited. */
  const [ruleEditor, setRuleEditor] = useState<{ kind: 'attribute' | 'node'; targetId: string } | null>(null);
  /** The lowest and highest loaded number of each column with a color scale (its shades go from one to the other). */
  const colorScaleRanges = useMemo(() => {
    const ranges = new Map<string, { min: number; max: number } | null>();
    for (const [columnId, colors] of columnColors) {
      const col = colors.scale && visibleLeafColumns.find((candidate) => candidate.id === columnId);
      if (col) ranges.set(columnId, scaleRange(treeRows.map(({ row }) => cellRuleValue(row, col, compiledExprs))));
    }
    return ranges;
  }, [columnColors, visibleLeafColumns, treeRows, compiledExprs]);
  /** Column whose setting in the view (colors, number format) is being edited. */
  const [columnOptionEditor, setColumnOptionEditor] = useState<ColumnOptionEditor | null>(null);
  /** Loaded cells breaking a rule, per column with a rule of its own (shown on its header). */
  const ruleFailureCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const col of visibleLeafColumns) {
      if (!col.validation && !legacyColumnRule(viewRules, col.id) && !col.required) continue;
      counts.set(col.id, treeRows.filter((treeRow) => cellRules.failuresOf(treeRow, col).length > 0).length);
    }
    return counts;
  }, [cellRules, treeRows, viewRules, visibleLeafColumns]);
  /** Where the open rule editor can put the rule: the attribute's own (every view), all cells of this view; a node's own, or its subtree's. */
  const ruleReaches = useMemo<RuleReach[]>(() => {
    if (!ruleEditor) return [];
    const { kind, targetId } = ruleEditor;
    if (kind === 'attribute') {
      const attribute = allLeafColumns.find((col) => col.id === targetId);
      return [
        { scope: 'attribute', label: 'This attribute', appliesTo: 'every cell of this attribute, in every view', initialRule: attribute?.validation ?? legacyColumnRule(viewRules, targetId) },
        { scope: 'all', label: 'All cells', appliesTo: 'every cell of this view (not names)', initialRule: viewRule(viewRules, 'all', 'all') },
      ];
    }
    return [
      { scope: 'row', label: 'This row only', appliesTo: 'every cell of this row (not its name)', initialRule: viewRule(viewRules, 'row', targetId) },
      { scope: 'subtree', label: 'This row and everything under it', appliesTo: 'every cell of this row and of every node under it (not names)', initialRule: viewRule(viewRules, 'subtree', targetId) },
    ];
  }, [ruleEditor, viewRules, allLeafColumns]);

  // Lookup maps for column metadata
  const customColByColumnId = useMemo(() => new Map(customColumns.map((cc) => [cc.id, cc])), [customColumns]);

  /** Hardcoded classes (services/hardcodedClasses.ts) stay in the Classes table: their rows can't be deleted or turned into text. */
  const isLockedRow = useCallback(
    (rowId: string) => tableId === CLASSES_TABLE_ID && HARDCODED_CLASS_IDS.has(rowId),
    [tableId],
  );

  const itemClassIds = useMemo(() => classesWithSubclasses(viewClassIds, classDataRows), [viewClassIds, classDataRows]);
  isItemHereRef.current = (madeInTableId, row) => !isColumnsSetup && nodeScope(madeInTableId) === nodeScope(tableId)
    && rowClassIds(row).some((classId) => itemClassIds.has(classId));

  /** Why a cell can't be edited, in words for the user; null: it can. */
  const whyNotEditable = useCallback((colId: string, rowId?: string): string | null => {
    const barred = isColumnsSetup && isOwnColumnSetting(colId) ? null : access.whyNot('edit', rowId === undefined ? undefined : [rowId]);
    if (barred) return barred;
    if (isColumnsSetup) {
      const editable = rowId !== undefined && isColumnSetupCellEditable(rowId, colId, targetCustomColIdsRef.current);
      if (editable) return null;
      if (!targetCustomColIdsRef.current.has(rowId ?? '')) return 'This is a built-in column: only its visibility and width can be changed.';
      return 'This property follows from the others, so it can’t be changed here.';
    }
    if (colId === CLASSES_COL_ID) return 'Classes are picked in the class menu.';
    if (tableId === CLASSES_TABLE_ID && rowId !== undefined && isSetInCode(rowId, colId)) {
      return 'This is a built-in class: its name, icon, colour and superclasses are set by the app. Its other cells are yours to edit.';
    }
    if (compiledExprs.has(colId)) return 'This column is computed by a formula. To change the formula: right-click the column’s header.';
    const cc = customColByColumnId.get(colId);
    // No metadata yet → fallback columns are editable.
    if (cc && isColumnReadOnly(cc)) return 'This column is read-only.';
    return cc && rowId !== undefined && lacksAttribute(rowId, colId) ? `“${cc.title || cc.id}” is not an attribute of this item’s classes.` : null;
  }, [access, compiledExprs, customColByColumnId, isColumnsSetup, tableId, lacksAttribute]);

  const isCellEditable = useCallback((colId: string, rowId?: string): boolean => whyNotEditable(colId, rowId) === null, [whyNotEditable]);

  /** Whether a column's values take notes (services/valueNote.ts): every column but the node's own (name, id…). */
  const takesValueNotes = (col: Column | undefined): col is Column =>
    Boolean(col) && !isColumnsSetup && tableId !== TABLES_TABLE_ID && !NOT_TOTALLED_COLUMNS.has(col!.id) && !col!.matrix;

  /** The note on a cell's value, edited over the cell like the value (Alt+N, or the cell's menu). */
  const openValueNoteEditor = (rowIndex: number, rowId: string, row: DataRow, col: Column) => {
    if (!takesValueNotes(col)) {
      toast.info('Notes are for the values of the other columns (the node itself takes comments and notes: Alt+Enter).');
      return;
    }
    if (!access.allow('edit', [rowId])) return;
    const field = valueNoteField(col.id);
    setEditingCell({ rowIndex, rowId, colId: field, value: valueNoteOf(row, col.id) ?? '', stored: row[field] ?? null });
  };

  const openCellEditor = (rowIndex: number, rowId: string, row: DataRow, col: Column) =>
    setEditingCell({ rowIndex, rowId, colId: col.id, value: formulaOfCell(row, col.id) ?? cellEditText(col, rowVal(row, col.id, col.sourcePath)), stored: row[col.id] ?? null });

  /**
   * An attempt to edit a locked cell gets a reason, not silence: or, where there is a way on, that way (which class
   * gets the missing attribute; in the columns setup, the dialog that changes a type). Returns whether it is locked.
   */
  const explainLocked = (colId: string, rowId: string): boolean => {
    const setupColumn = isColumnsSetup && colId === TYPE_COL_ID ? targetCustomColsRef.current.find((column) => column.id === rowId) : undefined;
    if (setupColumn) {
      setPropertiesCol(setupColumn);
      return true;
    }
    const reason = whyNotEditable(colId, rowId);
    if (reason && !isColumnsSetup && lacksAttribute(rowId, colId)) itemAttributes.ask(rowId, colId);
    else if (reason) toast.info(reason, { id: 'cell-locked' });
    return reason !== null;
  };

  // Results (local scan + server query) follow the debounced term; the input itself stays instant.
  const globalSearchTerm = useDebouncedValue(globalSearchQuery.trim(), GLOBAL_SEARCH_DEBOUNCE_MS);
  const globalSearchNeedle = globalSearchTerm.toLowerCase();
  const isGlobalSearchSettling = globalSearchQuery.trim() !== globalSearchTerm;

  // ── Reference columns ──────────────────────────────────────────────────────
  /** The nodes a reference cell points to, with their class icons; one this reader may not read shows as "Private item", without its name or id. */
  const referenceNodes = useCallback((row: DataRow, col: Column & { refTableId: string }): ReferenceNode[] | null => {
    // Effective classes as this device works them out (the same as in Properties; current before the server's copy).
    const ids = col.id === EFFECTIVE_CLASSES_COL_ID ? effectiveClassIds(row, classDataRows) : referenceIds(rowVal(row, col.id, col.sourcePath));
    if (ids.length === 0) return null;
    const targets = referenceRows.get(col.refTableId) ?? [];
    return ids.map((id) => {
      const target = targets.find((candidate) => String(candidate['id'] ?? '') === id);
      if (!target) return { id, title: linkedTitle(undefined, referenceSettled.has(col.refTableId)), badges: [] };
      // A class shows its own icon (Person: 👤), not that of the class of classes.
      const badgeClassIds = col.refTableId === CLASSES_TABLE_ID ? [id] : rowClassIds(target);
      return { id, title: rowTitle(target), richTitle: rowRichTitle(target), badges: badgesOfClasses(classBadgeById, badgeClassIds) };
    });
  }, [referenceRows, referenceSettled, classBadgeById, classDataRows]);
  /** A reference cell as text (sorting, grouping, copying): the referenced nodes' names. */
  const referenceLabel = useCallback((row: DataRow, col: Column & { refTableId: string }): string | null => (
    referenceNodes(row, col)?.map((node) => node.title).join(', ') ?? null
  ), [referenceNodes]);

  /** A cell as a pivot groups it: linked nodes by their names. */
  const pivotCell = useCallback((row: DataRow, col: Column): unknown => (
    isReferenceColumn(col) ? referenceLabel(row, col) : cellRuleValue(row, col, compiledExprs)
  ), [referenceLabel, compiledExprs]);

  /** Rows a reference cell can point to: the target table's rows, limited to the column's classes (subclasses included). */
  const referenceChoices = (col: Column & { refTableId: string }): DataRow[] => instancesFor(col, referenceRows, classDataRows);
  /** The nodes a reference column can refer to, as a searchable list: one for its cells' editor and its filter alike. */
  const referencePickerItems = (col: Column & { refTableId: string }): PickerItem[] =>
    referenceChoices(col).map((target) => ({ id: String(target['id'] ?? ''), label: rowTitle(target), node: nodePickerLook(target) }));
  const holdsSeveralReferences = useCallback(
    (col: Column) => isMultiReferenceColumn(col) || (tableId === CLASSES_TABLE_ID && CLASS_INHERITANCE_FIELDS.has(col.id)), [tableId],
  );
  /** A cell's text as its column's value; a link's: the node of that name. */
  const readCellText = useMemo(
    () => cellTextReader((col) => instancesFor(col, referenceRows, classDataRows), holdsSeveralReferences),
    [referenceRows, classDataRows, holdsSeveralReferences],
  );
  /** What a new node of a class must have besides its name. */
  const requiredOfClass = useCallback(async (classId: string): Promise<string[]> => {
    if (!api) return [];
    const columns = api.peekCustomColumns(classId) ?? await api.fetchCustomColumns(classId);
    return requiredOfNewItem(columns, classId, classDataRows);
  }, [api, classDataRows]);
  /** A reference column's picker: one for its cells and the Add dialog alike (new nodes can be made from the search). */
  const referencePickerSetup = (col: Column & { refTableId: string }): ReferencePickerSetup => ({
    single: !holdsSeveralReferences(col),
    title: col.label,
    items: referencePickerItems(col),
    createFromSearch: {
      classChoices: newReferenceClasses(col),
      requiredOf: requiredOfClass,
      createItem: (name, classId) => ({ id: newId(), label: name, newClassId: classId, node: nodePickerLook({ [FULL_NAME_COL_ID]: name, [CLASSES_COL_ID]: [classId] }) }),
    },
  });
  /** The values a filter keeps, as people read them: "yes or not set", "Anna or Bartek" (the names of the chosen nodes). */
  const filterValueLabel = (colId: string, value: string): string => {
    const col = allLeafColumns.find((candidate) => candidate.id === colId);
    if (col && isBooleanColumn(col)) return yesNoWords(value);
    const nodes = new Map(col && isReferenceColumn(col) ? (referenceRows.get(col.refTableId) ?? []).map((target) => [String(target['id'] ?? ''), target]) : []);
    return valuesWords(value, (one) => { const node = nodes.get(one); if (node) return rowTitle(node); return col && isReferenceColumn(col) ? linkedTitle(undefined, referenceSettled.has(col.refTableId)) : one; });
  };

  /** Classes an item made in a reference cell's picker can have: the column's (then their subclasses), else the target table's. */
  const newReferenceClasses = (col: Column & { refTableId: string }): ClassChoice[] => {
    if (col.refTableId === TABLES_TABLE_ID) return []; // a table is made with its own dialog
    const wanted = col.refClassIds?.length ? col.refClassIds : [col.refTableId];
    const ids = new Set([...wanted, ...(col.refClassIds?.length ? classesWithSubclasses(wanted, classDataRows) : [])]);
    return [...ids].map((id) => {
      const classRow = classDataRows.find((row) => String(row['id'] ?? '') === id);
      return { id, label: rowClasses.find((cls) => cls.id === id)?.name ?? (classRow ? rowTitle(classRow) : 'Unnamed class'), badges: classIdsBadges([id]) };
    });
  };

  const openReferenceEditor = useCallback((rowIndex: number, rowId: string, colId: string, anchor: { top: number; left: number }) => {
    setReferenceEditor({ rowIndex, rowId, colId, anchor });
  }, []);

  const cellSearchValue = useCallback((row: DataRow, col: Column): unknown => {
    if (isReferenceColumn(col)) return referenceLabel(row, col) ?? '';
    if (col.id === CLASSES_COL_ID) {
      return rowClassIds(row)
        .map((classId) => rowClasses.find((candidate) => candidate.id === classId)?.name ?? linkedTitle(undefined, true))
        .join(' ');
    }
    const compiled = compiledExprs.get(col.id);
    if (compiled) {
      try {
        return compiled(row);
      } catch {
        return '';
      }
    }
    return rowVal(row, col.id, col.sourcePath);
  }, [compiledExprs, rowClasses, referenceLabel]);

  const searchTableId = columnsSetupForTableId ?? tableId;
  const searchTableTitle = searchTables.find((table) => table.id === searchTableId)?.title || viewTitle || searchTableId;
  const searchResultTableId = globalSearchScope === 'all-tables' ? searchTableId : tableId;
  const searchResultTableTitle = globalSearchScope === 'all-tables' ? searchTableTitle : viewTitle || searchTableTitle;
  const allRowSearch = useAllRowSearch({
    api,
    enabled: isGlobalSearchOpen,
    term: globalSearchTerm,
    scope: globalSearchScope,
    tableId,
    tableTitle: searchTableTitle,
    tables: searchTables,
    filters,
    sort,
    customColumns,
  });

  /** A node of this table as changes are told with (History, the sync panel), and the recently used are listed. */
  const findNode: FindNode = useCallback((id) => {
    const row = rows.find((candidate) => String(candidate['id'] ?? '') === id);
    return row && { full_name: rowRichTitle(row) ?? rowTitle(row), classes: rowClassIds(row) };
  }, [rows]);
  const recent = useRecentSearch({
    api,
    enabled: isGlobalSearchOpen && globalSearchScope !== 'columns',
    everyTable: globalSearchScope === 'all-tables',
    tableId,
    tableTitle: searchTableTitle,
    tables: searchTables,
    rows,
    openNodeId: zoomRowId,
    findNode,
  });
  const globalSearchInput = useMemo((): GlobalSearchInput => ({
    needle: globalSearchNeedle,
    scope: globalSearchScope,
    tableId: searchResultTableId,
    tableTitle: searchResultTableTitle,
    allLeafColumns,
    visibleLeafColumns,
    hiddenColumnIds: hiddenSet,
    treeRows: isColumnsSetup && globalSearchScope === 'all-tables' ? [] : treeRows,
    loadedRows: isColumnsSetup && globalSearchScope === 'all-tables' ? [] : rows,
    serverRows: allRowSearch.query === globalSearchTerm ? allRowSearch.rows : [],
    allTables: allRowSearch.query === globalSearchTerm ? allRowSearch.tables : [],
    cellSearchValue: isColumnsSetup && globalSearchScope === 'all-tables'
      ? (row, column) => rowVal(row, column.id, column.sourcePath)
      : cellSearchValue,
  }), [allLeafColumns, allRowSearch, cellSearchValue, globalSearchNeedle, globalSearchScope, globalSearchTerm, hiddenSet, isColumnsSetup, rows, searchResultTableId, searchResultTableTitle, treeRows, visibleLeafColumns]);
  const globalSearchMatches = useMemo(() => buildGlobalSearchResults(globalSearchInput), [globalSearchInput]);
  // Nothing fits as typed, here or on the server: a typing mistake, maybe.
  const nothingFits = isGlobalSearchOpen && globalSearchMatches.length === 0 && globalSearchNeedle.length > 0
    && allRowSearch.query === globalSearchTerm && !allRowSearch.loading;
  const closestRows = useClosestRows({
    api,
    enabled: nothingFits,
    term: globalSearchTerm,
    scope: globalSearchScope,
    tableId: globalSearchScope === 'all-tables' ? searchTableId : tableId,
    tableTitle: searchResultTableTitle,
    tables: searchTables,
  });
  const closestAreIn = nothingFits && !closestRows.loading;
  const closestMatches = useMemo(
    () => (closestAreIn ? closestGlobalSearchResults(globalSearchInput, closestRows.tables) : { results: [], closest: false }),
    [closestAreIn, closestRows.tables, globalSearchInput],
  );
  const globalSearchResults = !globalSearchNeedle ? recent.results : nothingFits ? closestMatches.results : globalSearchMatches;

  /** Where a new node can go from this view: the view root first, then each ancestor up to the virtual root. */
  const viewRootParentChoices = useMemo<ParentChoice[]>(() => [
    ...[...zoomPath].reverse().map((row) => ({ id: String(row['id'] ?? ''), label: rowTitle(row) })),
    { id: null, label: 'Top level (whole table)' },
  ], [zoomPath]);

  /** Zoom into a node; the cursor lands on its first child. */
  const zoomIntoRow = (rowId: string) => {
    outliner.focusAfterRender(null, rowId);
    zoomTo(rowId);
  };

  /** Show the node where it is now: zoom into its parent (null = the top level) with the cursor on it. */
  const goToNodeUnder = (rowId: string, parentId: string | null) => {
    if (parentId === (zoomRowId ?? null)) {
      putCursorOnRow(rowId, parentId ?? undefined);
      return;
    }
    outliner.focusAfterRender(rowId, parentId);
    zoomTo(parentId);
  };

  /** "Move into…" also goes to the new place (remembered on this device). */
  const [goToMovedNode, setGoToMovedNode] = useState(() => localStore.getGoToMovedNode());

  /** Step out to the zoomed node's parent (or the virtual root); the cursor lands on the node we left. */
  const zoomOut = () => {
    if (!zoomRowId) return;
    const parent = zoomPath[zoomPath.length - 2];
    const parentId = parent ? String(parent['id'] ?? '') : null;
    outliner.focusAfterRender(zoomRowId, parentId);
    zoomTo(parentId);
  };

  /**
   * A new node, under the view's root or an ancestor (the + Add row line, the add button, the search's "+ New node"),
   * named `name` to start with; in the columns setup, a new column of the table being set up.
   */
  const openAddNodeDialog = (name = '') => {
    if (isColumnsSetup) {
      setAddColInitialName(name);
      openAddColumnDialog();
      return;
    }
    if (!access.allowAdding([zoomRowId ?? null])) return;
    setAddRowInitialName(name);
    setAddRowRelation(null);
    setAddRowChoosesParent(true);
    setShowAddRowDialog(true);
  };

  const addRowParentRows = useMemo(() => {
    const parentIds = addRowRelation?.parentIds ?? [];
    if (parentIds.length === 0) return [];
    return parentIds
      .map((parentId) => rows.find((candidate) => String(candidate['id'] ?? '') === parentId))
      .filter((row): row is DataRow => !!row);
  }, [addRowRelation, rows]);

  // A zoomed view shows the node's whole subtree at once.
  /** One page when every row is shown (zoomed, or the whole outline). */
  const paged = !zoomRowId && !wholeOutline;
  const totalPages = paged ? pageCount(total, perPage) : 1;

  // ── Handlers ──────────────────────────────────────────────────────────────

  const selectedTreeRowIds = (): string[] => {
    const ids = Array.from(selectedRows)
      .map((id) => treeRows[rowIndexById.get(id) ?? -1]?.rowId)
      .filter((id): id is string => !!id);
    if (ids.length > 0) return [...new Set(ids)];
    if (cursorPos && cursorPos.row >= 0 && cursorPos.row < treeRows.length) {
      return [treeRows[cursorPos.row].rowId];
    }
    return [];
  };

  const treeRowIdsWithDescendants = (rowIds: string[]): string[] => {
    const stack = [...rowIds];
    const seen = new Set<string>();

    while (stack.length > 0) {
      const rowId = stack.pop();
      if (!rowId || seen.has(rowId)) continue;
      seen.add(rowId);
      for (const childId of treeChildIdsByParent.get(rowId) ?? []) {
        stack.push(childId);
      }
    }

    return [...seen];
  };

  /** Expands / collapses the selected nodes; `recursive`: everything under them too. */
  const setRowsExpanded = (expand: boolean, recursive: boolean) => {
    const rootRowIds = selectedTreeRowIds();
    if (rootRowIds.length === 0) {
      toast.info('Select one or more rows first.');
      return;
    }

    const rowIds = recursive ? treeRowIdsWithDescendants(rootRowIds) : rootRowIds;
    setCollapsedRowIds((prev) => {
      const next = new Set(prev);
      for (const rowId of rowIds) {
        if (expand) next.delete(rowId);
        else if ((treeChildIdsByParent.get(rowId) ?? []).length > 0) next.add(rowId);
      }
      return next;
    });
  };

  const cellTargetFromKey = (key: string): CellTarget | null => {
    const parts = key.split(':');
    if (parts[0] !== 'cell') return null;
    const rowIndex = rowIndexOfKey(key);
    const colId = parts.slice(2).join(':');
    if (!Number.isFinite(rowIndex) || colId === ADD_COL_VIRTUAL_ID) return null;
    const rowId = treeRows[rowIndex]?.rowId;
    if (!rowId) return null;
    return { rowId, colId };
  };

  /** The cursor is on a '#' cell (it stands for the whole row). */
  const cursorOnRowNumber = () =>
    Boolean(cursorPos && cursorPos.row >= 0 && cursorPos.row < treeRows.length && selectableColumns[cursorPos.col]?.id === ROW_NUM_COL_ID);

  /** The node's menu (same as its bullet's), anchored at an element. */
  const openRowMenuAt = (rowId: string, rect: DOMRect | { bottom: number; left: number; top: number }, rowIds: string[] = [rowId]) => {
    setRowMenu({
      rowId,
      rowIds,
      anchor: { top: rect.bottom + window.scrollY + 2, left: rect.left + window.scrollX, flipBottom: rect.top + window.scrollY - 2 },
    });
  };

  /** Alt+Enter / menu key on a header: the same menu as right-clicking it, anchored under it. */
  const openHeaderMenu = (headerKey: string) => {
    const rect = wrapperRef.current?.querySelector(`[data-key="${CSS.escape(headerKey)}"]`)?.getBoundingClientRect();
    const anchor = { top: (rect?.bottom ?? 0) + window.scrollY, left: (rect?.left ?? 0) + window.scrollX };
    if (headerKey === ROW_NUM_HEADER_KEY) {
      setRowNumberHeaderMenu(anchor);
      return;
    }
    const columnId = headerKey.split(':')[1];
    if (columnId === ADD_COL_VIRTUAL_ID) {
      setAddColumnMenu(anchor);
      return;
    }
    setMenuAnchor(anchor);
    setOpenMenuColumn(columnId);
  };

  const openSelectedCellMenu = () => {
    // A header (the cursor's, or a selected group header): its column menu.
    const headerKey = (cursorPos && cursorPos.row < 0 ? cursorToKeyFn(cursorPos) : null)
      ?? selectedKeys.find((key) => key.startsWith('header:'));
    if (headerKey?.startsWith('header:')) {
      openHeaderMenu(headerKey);
      return;
    }
    // On '#' the target is the whole row: its node menu.
    if (cursorOnRowNumber() && cursorPos) {
      const key = cursorToKeyFn(cursorPos);
      const rect = key ? wrapperRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.getBoundingClientRect() : undefined;
      const cursorRowId = treeRows[cursorPos.row].rowId;
      openRowMenuAt(cursorRowId, rect ?? { bottom: 0, left: 0, top: 0 }, rowWithSelection(cursorRowId));
      return;
    }
    openCellMenu('menu');
  };

  /** The menu of the selected cells (else the cursor's); `mode`: only its comment or note editor. */
  const openCellMenu = (mode: 'menu' | 'note' | 'comment') => {
    const cursorKey = cursorPos ? cursorToKeyFn(cursorPos) : null;
    const selectedCellKeys = selectedKeys.filter((key) => cellTargetFromKey(key));
    const cursorTarget = cursorKey ? cellTargetFromKey(cursorKey) : null;
    const targetKeys = selectedCellKeys.length > 0
      ? selectedCellKeys
      : cursorKey && cursorTarget
        ? [cursorKey]
        : [];
    const seen = new Set<string>();
    const targets: CellTarget[] = [];

    for (const key of targetKeys) {
      const target = cellTargetFromKey(key);
      if (!target) continue;
      const targetId = `${target.rowId}:${target.colId}`;
      if (seen.has(targetId)) continue;
      seen.add(targetId);
      targets.push(target);
    }

    if (targets.length === 0) {
      toast.info('Select one or more cells first.');
      return;
    }

    const anchorKey = cursorKey && cursorTarget && targetKeys.includes(cursorKey)
      ? cursorKey
      : targetKeys[0];
    const rect = anchorKey
      ? wrapperRef.current?.querySelector(`[data-key="${CSS.escape(anchorKey)}"]`)?.getBoundingClientRect()
      : null;
    const fallbackRect = wrapperRef.current?.getBoundingClientRect();
    setCellMenu({
      anchor: {
        top: (rect?.bottom ?? fallbackRect?.top ?? 0) + window.scrollY + 4,
        left: (rect?.left ?? fallbackRect?.left ?? 0) + window.scrollX,
      },
      targets,
      focusOnOpen: true,
      returnFocusKey: anchorKey,
      remarkOnly: mode !== 'menu',
    });
    const [first, ...others] = targets;
    const existing = mode !== 'menu' && others.length === 0
      ? cellRemarks[`${first.rowId}:${first.colId}`]?.find((remark) => remark.kind === mode) : undefined;
    setCellMenuMode(mode);
    setDraftText(existing?.body ?? '');
  };

  /**
   * Give the keyboard back to the table, with the cursor on `key` (default: where it is). Focus goes to the grid
   * container, never to a cell: the cursor is shown by the selection styling, so no cell keeps a stale focus
   * outline when the cursor moves on.
   */
  const focusTableCell = (key?: string | null) => {
    window.setTimeout(() => {
      const cursorKey = cursorPos ? cursorToKeyFn(cursorPos) : null;
      const exists = key && wrapperRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`);
      // A cell inside the current selection keeps the selection (e.g. a menu opened on a multi-row selection).
      if (key && key !== cursorKey && exists && !selectedKeys.includes(key)) selectKey(key, false);
      else wrapperRef.current?.focus({ preventScroll: true });
    }, 0);
  };

  /** Set by a menu action that moves focus itself (e.g. opens the new node's editor): closing must not steal it back. */
  const menuActionTakesFocusRef = useRef(false);

  /** A note or comment on whole nodes (not one of their cells): the remark editor alone, closing on Back. */
  const nodeRemark = (rowIds: string[], kind: 'note' | 'comment') => {
    const existing = rowIds.length === 1 ? cellRemarks[`${rowIds[0]}:${NODE_REMARK_COLUMN_ID}`]?.find((r) => r.kind === kind) : undefined;
    return {
      label: `${existing ? 'Edit' : 'Add'} ${kind}${rowIds.length > 1 ? ` on ${rowIds.length} nodes` : ''}…`,
      open: (anchor: { top: number; left: number }) => {
        setRowMenu(null);
        setCellMenu({ anchor: { top: anchor.top, left: anchor.left }, targets: rowIds.map((rowId) => ({ rowId, colId: NODE_REMARK_COLUMN_ID })), remarkOnly: true });
        setCellMenuMode(kind);
        setDraftText(existing?.body ?? '');
      },
    };
  };
  /** A comment or note on the text selected in the cell being edited (the edit is saved first). */
  const remarkOnSelection = (kind: 'note' | 'comment', quote: string, at: { top: number; left: number }) => {
    if (!editingCell) return;
    const { rowId, colId } = editingCell;
    commitEdit();
    const existing = cellRemarks[`${rowId}:${colId}`]?.find((remark) => remark.kind === kind && remarkQuoteOn(remark, rowId, colId) === quote);
    setCellMenu({ anchor: { top: at.top + window.scrollY, left: at.left + window.scrollX }, targets: [{ rowId, colId, quote }], remarkOnly: true });
    setCellMenuMode(kind);
    setDraftText(existing?.body ?? '');
  };
  const nodeRemarkButtons = (rowIds: string[], anchor: { top: number; left: number }) => (['comment', 'note'] as const).filter((kind) => access.may(kind, rowIds)).map((kind) => {
    const remark = nodeRemark(rowIds, kind);
    return <button key={kind} type="button" onClick={() => remark.open(anchor)}><MenuIcon icon={kind === 'note' ? StickyNote : MessageSquare} />{remark.label}<MenuShortcut keys={commandHint(kind)} /></button>;
  });

  const closeCellMenu = () => {
    const returnFocusKey = cellMenu?.returnFocusKey;
    setCellMenu(null);
    if (menuActionTakesFocusRef.current) {
      menuActionTakesFocusRef.current = false;
      return;
    }
    focusTableCell(returnFocusKey);
  };

  /** A column's name, for words shown to the user (history). */
  const columnTitle = (columnId: string): string =>
    (columnId === 'full_name' ? 'the name' : allLeafColumns.find((column) => column.id === columnId)?.label || 'a column');

  /** A cell in conflict, in words. */
  const conflictCellName = ({ rowId, columnId }: CellConflict): string => {
    const row = rows.find((candidate) => String(candidate['id'] ?? '') === rowId);
    return `${columnTitle(columnId)} of “${row ? rowTitle(row) : NO_NAME}”`;
  };

  /** One of a cell's values in conflict, as the cell would show it. */
  const renderConflictValue = ({ rowId, columnId }: CellConflict, value: unknown): React.ReactNode => {
    const column = allLeafColumns.find((candidate) => candidate.id === columnId);
    const row = { ...rows.find((candidate) => String(candidate['id'] ?? '') === rowId), [columnId]: value } as DataRow;
    if (!column) return String(value);
    return renderCellValue(row, column);
  };

  /** A cell's value as the table shows it (outside the table: conflicts, the slideshow). */
  const renderCellValue = (row: DataRow, column: Column): React.ReactNode => {
    const columnId = column.id;
    return (
      <CellContent
        row={row}
        colId={columnId}
        types={column.types}
        formatNumericStrings={isNumericColumn(column)}
        numberFormat={numberFormats.get(columnId)}
        hasNote={false}
        hasComment={false}
        referenceNodes={isReferenceColumn(column) ? referenceNodes(row, column) : undefined}
      />
    );
  };

  /** Opens the history of the table, of node `rowId`, or of its cell in column `columnId`. */
  const openHistory = (rowId?: string, columnId?: string) => {
    const row = rowId ? rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId) : undefined;
    const node = `“${row ? rowTitle(row) : NO_NAME}”`;
    if (columnsSetupForTableId) {
      // The columns setup is a view of the table's columns: a row's history is its column's (every change to
      // it), logged under the table itself; the setup has no history of its own.
      const subject = rowId ? `the column ${node}` : 'this table';
      setHistoryView({ scope: { tableId: columnsSetupForTableId, rowId }, subject });
      return;
    }
    const subject = !rowId ? 'this table' : columnId ? `${columnTitle(columnId)} of ${node}` : node;
    setHistoryView({ scope: { tableId, rowId, columnId }, subject });
  };

  /** Outliner entries of a row's Alt+Enter menu. */
  const outlinerMenuActions = (rowId: string, anchor: { top: number; left: number }) => {
    const rowIndex = cursorPos && treeRows[cursorPos.row]?.rowId === rowId
      ? cursorPos.row
      : treeRows.findIndex((treeRow) => treeRow.rowId === rowId);
    const mayEdit = access.may('edit', [rowId]);
    const takeFocus = (action: () => void) => () => {
      menuActionTakesFocusRef.current = true;
      action();
    };
    return [
      ...(!mayEdit ? [] : [
      { id: 'outliner-add-child', icon: CornerDownRight, label: 'Add child', run: takeFocus(() => outliner.runOnRow({ type: 'add', kind: 'child', viaDialog: false }, rowIndex)) },
      { id: 'outliner-add-sibling', icon: ListPlus, label: 'Add sibling below', run: takeFocus(() => outliner.runOnRow({ type: 'add', kind: 'sibling', viaDialog: false }, rowIndex)) },
      ]),
      { id: 'outliner-zoom-in', icon: ZoomIn, label: 'Zoom in (show only this node)', run: takeFocus(() => zoomIntoRow(rowId)) },
      ...(!mayEdit ? [] : [
      { id: 'time-tracking-toggle', icon: Timer, label: timeTracking.menuLabel(rowId), run: () => toggleTimer(rowId) },
      { id: 'node-done-toggle', icon: CircleCheck, label: completion.doneLabel(rowWithSelection(rowId)), run: () => toggleDone(rowWithSelection(rowId)) },
      { id: 'node-move-into', icon: FolderInput, label: 'Move into…', run: takeFocus(() => openMoveRows(rowWithSelection(rowId), anchor)) },
      { id: 'node-add-existing-child', icon: ListPlus, label: 'Add existing node as child…', run: takeFocus(() => openMoveRows([rowId], anchor, 'add-child')) },
      ]),
      { id: 'node-share', icon: Share2, label: 'Share…', run: takeFocus(() => setShareRowIds(rowWithSelection(rowId))) },
      { id: 'node-pin-toggle', icon: Pin, label: pinLabel(rowId), run: () => togglePinned(rowId) },
      ...(mayEdit ? [{ id: 'node-duplicate', icon: CopyPlus, label: 'Duplicate', run: takeFocus(() => duplicateNodes(rowWithSelection(rowId))) }] : []),
      { id: 'node-copy', icon: Copy, label: 'Copy', run: () => copyNodes(rowWithSelection(rowId), 'copy') },
      ...(mayEdit ? [{ id: 'node-cut', icon: Scissors, label: 'Cut', run: () => copyNodes(rowWithSelection(rowId), 'cut') }] : []),
      ...(pasteLabel && mayEdit ? [{ id: 'node-paste-inside', icon: ClipboardPaste, label: pasteLabel, run: takeFocus(() => pasteInsideChecked(rowId)) }] : []),
    ];
  };

  // When a menu closes and focus would be left on nothing, the keyboard goes back to the table
  // (editors and dialogs opened by a menu item take focus themselves and are left alone).
  const anyMenuOpen = Boolean(rowMenu || rowNumberHeaderMenu || addColumnMenu || openMenuColumn || cellMenu || shareColumnId);
  useEffect(() => {
    if (anyMenuOpen) return;
    const timer = window.setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) focusTableCell();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [anyMenuOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Last Ctrl+A: which node's children it selected, so pressing it again widens to that node's whole subtree. */
  const lastSelectAllRef = useRef<{ scopePath: string; level: 'children' | 'subtree'; signature: string } | null>(null);

  /** Select whole rows (every visible cell) of the displayed rows whose path is accepted. */
  const selectTreeRows = (accept: (treeRow: TreeRow) => boolean): string => {
    const keys = treeRowsRef.current.flatMap((treeRow, rowIndex) =>
      (accept(treeRow) ? visibleLeafColumns.map((col) => `cell:${treeRow.pathKey}:${col.id}`) : []));
    setSelectedKeys(keys);
    return keys.join('|');
  };

  /**
   * Ctrl+A: the children of the node under the cursor (expanding it), or of its parent when it has none;
   * pressing it again widens to that node's whole subtree. The scope '' is the view root.
   */
  const selectAllChildren = () => {
    const treeRow = cursorPos && cursorPos.row >= 0 ? treeRows[cursorPos.row] : undefined;
    const parentPathOf = (pathKey: string) => pathKey.slice(0, Math.max(0, pathKey.lastIndexOf('/')));
    const scopePath = treeRow?.hasChildren ? treeRow.pathKey : treeRow ? parentPathOf(treeRow.pathKey) : '';
    const inScope = (pathKey: string) => scopePath === '' || pathKey.startsWith(`${scopePath}/`);
    const last = lastSelectAllRef.current;
    const widen = last?.scopePath === scopePath && last.level === 'children' && last.signature === selectedKeys.join('|');
    const depth = scopePath === '' ? 0 : scopePath.split('/').length;
    const select = () => {
      const signature = selectTreeRows((row) => inScope(row.pathKey) && (widen || row.depth === depth));
      lastSelectAllRef.current = { scopePath, level: widen ? 'subtree' : 'children', signature };
    };
    if (treeRow?.hasChildren && !treeRow.isExpanded) {
      setCollapsedRowIds((prev) => { const next = new Set(prev); next.delete(treeRow.rowId); return next; });
      setTimeout(select, 0); // after the children are displayed
      return;
    }
    select();
  };

  /** Move the cursor (same column) to the displayed parent of its row; false at the top of the view. */
  const moveCursorToParent = (): boolean => {
    if (!cursorPos || cursorPos.row < 0 || cursorPos.row >= treeRows.length) return false;
    const { depth } = treeRows[cursorPos.row];
    if (depth === 0) return false;
    // The nearest row above at depth-1 is this occurrence's parent (a node can show under several parents).
    let parentIndex = cursorPos.row - 1;
    while (parentIndex >= 0 && treeRows[parentIndex].depth !== depth - 1) parentIndex--;
    const colId = allColumnsForSelection[cursorPos.col]?.id;
    if (parentIndex < 0 || !colId) return false;
    selectKey(cellKey(parentIndex, colId), false);
    return true;
  };

  /** Rows that fit on screen, measured by the cursor's row (rows can be taller when text wraps). */
  const visibleRowsPerPage = (): number => {
    const wrap = wrapperRef.current;
    const key = cursorPos ? cursorToKeyFn(cursorPos) : null;
    const cell = key ? wrap?.querySelector(`[data-key="${CSS.escape(key)}"]`) : null;
    const rowHeight = cell?.closest('tr')?.getBoundingClientRect().height || 32;
    const headerHeight = wrap?.querySelector('thead')?.getBoundingClientRect().height ?? 0;
    return Math.max(1, Math.floor(((wrap?.clientHeight ?? 0) - headerHeight) / rowHeight) - 1);
  };

  /**
   * Spreadsheet navigation (Google Sheets keys); with Shift each one selects from the current cell to there:
   * Home → tree column, End → last column, Ctrl+Home / Ctrl+End → top-left / bottom-right,
   * Ctrl+↑ / Ctrl+↓ → first / last row, Ctrl+Shift+← / → → first / last column (selecting),
   * PageUp / PageDown → a screenful of rows; Shift+Space / Ctrl+Space select the row / column,
   * Esc keeps only the cursor's cell. True when the key was handled.
   */
  const handleNavigationKey = (e: React.KeyboardEvent): boolean => {
    if (e.altKey || treeRows.length === 0) return false;
    const modifier = e.ctrlKey || e.metaKey;
    const lastRow = treeRows.length - 1;
    const lastCol = selectableColumns.length - 1;
    const row = Math.min(Math.max(cursorPos?.row ?? 0, 0), lastRow);
    const col = Math.min(Math.max(cursorPos?.col ?? 0, 0), lastCol);
    const jumpTo = (target: { row: number; col: number }) => {
      e.preventDefault();
      const key = cursorToKeyFn(target);
      if (key) selectKey(key, false, e.shiftKey);
      return true;
    };

    if (e.key === 'Home') return jumpTo(modifier ? { row: 0, col: 0 } : { row, col: showRowNumbers ? 1 : 0 });
    if (e.key === 'End') return jumpTo(modifier ? { row: lastRow, col: lastCol } : { row, col: lastCol });
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      const page = visibleRowsPerPage();
      return jumpTo({ row: Math.min(Math.max(row + (e.key === 'PageUp' ? -page : page), 0), lastRow), col });
    }
    if (modifier && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      return jumpTo({ row: e.key === 'ArrowUp' ? 0 : lastRow, col });
    }
    // Ctrl+← / → without Shift stay below (Ctrl+← in the first column goes to the parent).
    if (modifier && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      return jumpTo({ row, col: e.key === 'ArrowLeft' ? 0 : lastCol });
    }
    if (e.key === ' ' && e.shiftKey !== modifier && cursorPos) {
      e.preventDefault();
      if (e.shiftKey) selectBlock({ row, col: 0 }, { row, col: lastCol });
      else selectBlock({ row: 0, col }, { row: lastRow, col });
      return true;
    }
    if (e.key === 'Escape' && !modifier && !e.shiftKey && selectedKeys.length > 1) {
      e.preventDefault();
      collapseToCursor();
      return true;
    }
    return false;
  };

  const openClassEditor = (rowId: string, anchor: ClassEditorState['anchor']) => {
    if (access.allow('edit', [rowId])) setClassEditorState({ rowId, anchor });
  };

  /** Where a popover of the cursor's cell goes: right below it. */
  const belowCursor = () => {
    const key = cursorPos ? cursorToKeyFn(cursorPos) : null;
    const rect = key ? wrapperRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.getBoundingClientRect() : undefined;
    return { top: rect?.bottom ?? 120, left: rect?.left ?? 120 };
  };

  const remarkFromKeyboard = (kind: 'note' | 'comment') => {
    if (!access.allow(kind, selectedTreeRowIds())) return;
    if (!cursorOnRowNumber()) { openCellMenu(kind); return; }
    const { top, left } = belowCursor();
    nodeRemark(selectedTreeRowIds(), kind).open({ top: top + window.scrollY, left: left + window.scrollX });
  };

  const hideSelectedColumns = () => {
    const ids = (selectedCellBlock()?.columns ?? []).map((column) => column.id).filter((id) => id !== treeColumnId);
    if (ids.length === 0) toast.info('The column with the node names stays.');
    else hideColumns(ids);
  };

  /** The commands with a shortcut of their own (tableCommands.ts), on the cursor's or the selected nodes / cells. */
  const runTableCommand = (command: TableCommand) => {
    if (command === 'export') { setExportOpen(true); return; }
    if (command === 'import') { if (!isColumnsSetup && access.allow('edit')) setImportOpen(true); return; }
    if (command === 'recycleBin') { if (access.allow('edit')) deletion.openBin(); return; }
    if (command === 'slideshow') { openSlideshow(); return; }
    if (command === 'aiFill') { if (!isColumnsSetup && access.allow('edit')) setShowAiFill(true); return; }
    const treeRow = cursorPos ? treeRows[cursorPos.row] : undefined;
    const columnId = cursorPos ? selectableColumns[cursorPos.col]?.id : undefined;
    if (command === 'columnMenu') {
      const headerKey = columnId && (columnId === ROW_NUM_COL_ID ? ROW_NUM_HEADER_KEY : leafHeaderKey.get(columnId));
      if (headerKey) openHeaderMenu(headerKey);
      return;
    }
    if (!treeRow) { toast.info('Put the cursor on a node first.'); return; }
    const { rowId } = treeRow;
    const ofNode = !columnId || columnId === ROW_NUM_COL_ID || columnId === ADD_COL_VIRTUAL_ID;
    const run: Record<Exclude<TableCommand, 'export' | 'import' | 'recycleBin' | 'columnMenu' | 'slideshow' | 'aiFill'>, () => void> = {
      properties: () => setPropertiesRowId(rowId),
      classes: () => { if (tableId !== TABLES_TABLE_ID && !isColumnsSetup) openClassEditor(rowId, belowCursor()); },
      copyLink: () => void copyLink(ofNode || columnId === treeColumnId ? sharedLink(tableId, [rowId], window.location) : window.location.href),
      pin: () => togglePinned(rowId),
      comment: () => remarkFromKeyboard('comment'),
      note: () => remarkFromKeyboard('note'),
      history: () => { if (access.allow('edit', [rowId])) openHistory(rowId, ofNode ? undefined : columnId); },
      valueNote: () => {
        const column = allLeafColumns.find((candidate) => candidate.id === columnId);
        if (cursorPos && column) openValueNoteEditor(cursorPos.row, rowId, treeRow.row, column);
      },
      hideNodes: () => hideRows(selectedTreeRowIds()),
      hideColumns: hideSelectedColumns,
      moveFirst: () => moveRowTo(treeRow.pathKey, 0),
      moveLast: () => moveRowTo(treeRow.pathKey, siblingTreeRows(treeRows, treeRow).length - 1),
      showCursor: () => {
        const key = cursorPos && cursorToKeyFn(cursorPos);
        if (key) wrapperRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'center', inline: 'nearest' });
      },
    };
    run[command]();
  };

  const handleTableKeyDown = (e: React.KeyboardEvent) => {
    if (editingCell) return; // let the input handle keys
    // Menus and dialogs opened from the table render on <body> but React passes their keys up to here: typing in
    // their search or text boxes must stay there (not open the table's search, not move its cursor).
    if (!wrapperRef.current?.contains(e.target as Node)) return;

    // Ctrl/Cmd+/ or ?: the list of keyboard shortcuts.
    if (((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '/') || (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      e.preventDefault();
      setShortcutsHelpOpen(true);
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyA') {
      e.preventDefault(); // not the browser's select-all-text
      selectAllChildren();
      return;
    }

    // Ctrl+Shift+D: duplicate the node(s) under the cursor (each copy right below its original).
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.shiftKey && e.code === 'KeyD') {
      const cursorRowId = cursorPos ? treeRows[cursorPos.row]?.rowId : undefined;
      if (!cursorRowId) return;
      e.preventDefault(); // not the browser's bookmark-all-tabs
      duplicateNodes(rowWithSelection(cursorRowId));
      return;
    }

    // App clipboard: Ctrl+C / Ctrl+X the node(s) under the cursor, Ctrl+V pastes inside the node under the cursor.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && ['KeyC', 'KeyX', 'KeyV'].includes(e.code)) {
      const cursorRowId = cursorPos ? treeRows[cursorPos.row]?.rowId : undefined;
      // Ctrl+V with no node under the cursor pastes inside the zoomed node (see pasteFromClipboard).
      if (!cursorRowId && !(e.code === 'KeyV' && zoomRowId)) return;
      // Ctrl+V: the paste lands in the paste catcher (see pasteFromClipboard), then focus comes back.
      if (e.code === 'KeyV') {
        pasteCatcherRef.current?.focus({ preventScroll: true });
        setTimeout(() => {
          if (document.activeElement === pasteCatcherRef.current) wrapperRef.current?.focus({ preventScroll: true });
        }, 0);
        return;
      }
      if (!cursorRowId) return;
      e.preventDefault();
      const block = selectedCellBlock();
      if (block && actsOnValues(block)) {
        copyValues(block, e.code === 'KeyX');
        return;
      }
      copyNodes(rowWithSelection(cursorRowId), e.code === 'KeyX' ? 'cut' : 'copy');
      return;
    }

    // Spreadsheet-like value cells: Backspace clears them, Ctrl/Cmd+D fills the top value down.
    if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      const block = selectedCellBlock();
      if (block && actsOnValues(block)) {
        e.preventDefault();
        clearValues(block);
        return;
      }
    }
    // Ctrl/Cmd+H: Find and replace, as in Google Sheets and Docs.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyH') {
      e.preventDefault();
      if (access.allow('edit')) setFindReplaceOpen(true);
      return;
    }
    // Ctrl/Cmd+; today's date, with Shift the time, with Alt+Shift both, into the selected cells (as in Sheets).
    const now = nowShortcut(e);
    if (now) {
      const block = selectedCellBlock();
      if (block) {
        e.preventDefault();
        insertNow(block, now);
        return;
      }
    }
    // Ctrl/Cmd+D fills the top value down, as in Google Sheets; Alt+R the left value right (Ctrl+R stays the
    // browser's reload).
    const fillsDown = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyD';
    const fillsRight = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyR';
    if (fillsDown || fillsRight) {
      const block = selectedCellBlock();
      if (block && settings$.value.valueCells === 'sheet') {
        e.preventDefault();
        if (fillsDown) fillDown(block);
        else fillRight(block);
        return;
      }
    }

    const plainEnter = e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    // The menu key, or plain Enter on a '#' cell (the row has nothing to edit there): the cell's / node's menu.
    if (e.key === 'ContextMenu' || e.key === 'Apps' || (plainEnter && cursorOnRowNumber())) {
      e.preventDefault();
      e.stopPropagation();
      openSelectedCellMenu();
      return;
    }

    // Delete (Cmd+Backspace on a Mac keyboard) deletes the selected nodes, after a confirmation.
    if ((e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) || (e.key === 'Backspace' && e.metaKey)) {
      e.preventDefault();
      // A whole column selected (its header clicked) is not every node to delete.
      if (selectedKeys.some((key) => key.startsWith('header:'))) {
        toast.info('A whole column is selected, so no nodes are deleted. To delete the column, use its menu (☰).', { id: 'delete-column-selection' });
        return;
      }
      requestRowsDelete(selectedTreeRowIds());
      return;
    }

    // Ctrl/Cmd+Z: undo; Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z: redo.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyZ' || (e.code === 'KeyY' && !e.shiftKey))) {
      e.preventDefault();
      undoOrRedo(e.code === 'KeyY' || e.shiftKey ? 'redo' : 'undo');
      return;
    }

    // Alt+X marks the selected nodes complete (or not complete again).
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyX') {
      e.preventDefault();
      toggleDone(selectedTreeRowIds());
      return;
    }

    const command = tableCommandOf(e);
    if (command) {
      e.preventDefault();
      runTableCommand(command);
      return;
    }

    // Ctrl/Cmd+Shift+M: move the selected nodes into another node (searchable list of new parents).
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyM') {
      e.preventDefault();
      openMoveRows(selectedTreeRowIds(), belowCursor());
      return;
    }

    // Alt+Shift+A: add an existing node (searchable) as a child of the node under the cursor.
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyA') {
      const cursorRowId = cursorPos ? treeRows[cursorPos.row]?.rowId : undefined;
      if (!cursorRowId) return;
      e.preventDefault();
      openMoveRows([cursorRowId], belowCursor(), 'add-child');
      return;
    }

    // Alt+S: share the selected nodes.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyS') {
      e.preventDefault();
      const selected = selectedTreeRowIds();
      if (selected.length > 0) setShareRowIds(selected);
      return;
    }

    // Alt+T starts / stops time tracking on the row under the cursor.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyT') {
      e.preventDefault();
      const rowId = cursorPos ? treeRows[cursorPos.row]?.rowId : undefined;
      if (rowId) toggleTimer(rowId);
      return;
    }

    // Tab with no row under the cursor keeps moving focus (so keyboard users can leave the table).
    const onBodyRow = Boolean(cursorPos && cursorPos.row >= 0 && cursorPos.row < treeRows.length);
    if (e.key === 'Tab' && !onBodyRow) return;
    if (outliner.handleGridKey(e)) return;

    // F2 edits the cell, as in Google Sheets / Excel (same as Enter; it has no modified variants).
    const isF2 = e.key === 'F2' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if (e.key === 'Enter' || isF2) {
      // Alt+Enter (without Ctrl/Cmd) is the cell/node context menu.
      if (e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        openSelectedCellMenu();
        return;
      }

      const selectedColumnId = cursorPos ? allColumnsForSelection[cursorPos.col]?.id : undefined;
      // On the virtual add-column column: open the dialog regardless of row
      if (selectedColumnId === ADD_COL_VIRTUAL_ID) {
        e.preventDefault();
        openAddColumnDialog();
        return;
      }
      if (selectedColumnId === CLASSES_COL_ID && cursorPos && cursorPos.row >= 0 && cursorPos.row < treeRows.length) {
        e.preventDefault();
        const rowId = treeRows[cursorPos.row]?.rowId ?? '';
        const key = cellKey(cursorPos.row, CLASSES_COL_ID);
        const rect = wrapperRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.getBoundingClientRect();
        openClassEditor(rowId, { top: rect?.bottom ?? 0, left: rect?.left ?? 0 });
        return;
      }
      if (cursorPos && cursorPos.row === treeRows.length) {
        e.preventDefault();
        openAddNodeDialog();
        return;
      }
      if (cursorPos && cursorPos.row >= 0) {
        const col = selectableColumns[cursorPos.col];
        const row = treeRows[cursorPos.row]?.row;
        if (col && row && isCellEditable(col.id, String(row['id'] ?? '')) && isReferenceColumn(col)) {
          e.preventDefault();
          const key = cellKey(cursorPos.row, col.id);
          const rect = wrapperRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.getBoundingClientRect();
          openReferenceEditor(cursorPos.row, String(row['id'] ?? ''), col.id, { top: rect?.bottom ?? 0, left: rect?.left ?? 0 });
        } else if (col && isBooleanColumn(col) && row && isCellEditable(col.id, String(row['id'] ?? ''))) {
          // Enter on a yes/no cell toggles it.
          e.preventDefault();
          saveCellValue(cursorPos.row, String(row['id'] ?? ''), col.id, nextBooleanValue(col, rowVal(row, col.id, col.sourcePath)));
        } else if (col && row && isCellEditable(col.id, String(row['id'] ?? '')) && !isRatingColumn(col) && !isFileColumn(col)) {
          e.preventDefault();
          openCellEditor(cursorPos.row, String(row['id'] ?? ''), row, col);
        } else if (col && row) {
          e.preventDefault(); // else the same Enter presses the first button of the dialog it opens
          explainLocked(col.id, String(row['id'] ?? ''));
        }
      }
      return;
    }

    if (handleNavigationKey(e)) return;

    // Typing a letter (or digit, symbol) in the table opens search with it: never edits the cell.
    // Keys with their own meaning here (space, -, =, +, ?) are handled above or below.
    // Letters typed fast, before the search box has focus, still land here: they are added, not swapped in.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !' -=+?'.includes(e.key)) {
      e.preventDefault();
      const typed = e.key;
      const opening = searchTypedRef.current;
      setGlobalSearchQuery((previous) => (opening ? previous + typed : typed));
      searchTypedRef.current = true;
      setSearchOpenedByTyping(true);
      setIsGlobalSearchOpen(true);
      return;
    }

    // - / = collapse / expand the selected nodes (Workflowy-like); with Alt: everything under them too.
    // Keys by position as well (Alt changes the character on some keyboards); Ctrl +/- stays the browser's zoom.
    if (!e.ctrlKey && !e.metaKey) {
      const collapse = e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract';
      const expand = e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd';
      if (collapse || expand) {
        e.preventDefault();
        setRowsExpanded(expand, e.altKey);
        return;
      }
    }

    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();

    // Alt+→ zooms into the row under the cursor, Alt+← steps out to the parent (like browser Forward / Back).
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      if (e.key === 'ArrowRight') {
        const rowId = cursorPos ? treeRows[cursorPos.row]?.rowId : undefined;
        if (rowId) zoomIntoRow(rowId);
      } else {
        zoomOut();
      }
      return;
    }

    if (e.ctrlKey && e.altKey && e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      setRowsExpanded(e.key === 'ArrowRight', true);
      return;
    }

    if (e.altKey && !e.ctrlKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const rowId = cursorPos ? treeRows[cursorPos.row]?.rowId : undefined;
      if (rowId) moveRowBy(rowId, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }

    if (e.ctrlKey && e.altKey && !e.shiftKey && cursorPos && cursorPos.row >= 0 && cursorPos.row < treeRows.length) {
      const treeRow = treeRows[cursorPos.row];
      if (e.key === 'ArrowRight' && treeRow.hasChildren && !treeRow.isExpanded) {
        setCollapsedRowIds((prev) => {
          const next = new Set(prev);
          next.delete(treeRow.rowId);
          return next;
        });
        return;
      }
      if (e.key === 'ArrowLeft') {
        if (treeRow.hasChildren && treeRow.isExpanded) {
          setCollapsedRowIds((prev) => new Set(prev).add(treeRow.rowId));
          return;
        }
        if (moveCursorToParent()) return;
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') return;
    }

    // Sheet-style Ctrl/Cmd+← / →: jump to the first / last column; Ctrl+← already in the first column goes to the parent.
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && cursorPos) {
      const targetCol = e.key === 'ArrowLeft' ? 0 : selectableColumns.length - 1;
      if (cursorPos.col !== targetCol) {
        const key = cursorToKeyFn({ row: cursorPos.row, col: targetCol });
        if (key) selectKey(key, false);
        return;
      }
      if (e.key === 'ArrowRight') return;
    }

    // Outliner: ← in the leftmost column goes to the parent node (in a zoomed view, out to the zoomed node).
    if (e.key === 'ArrowLeft' && !e.shiftKey && !e.altKey && cursorPos?.col === 0
      && cursorPos.row >= 0 && cursorPos.row < treeRows.length) {
      if (!moveCursorToParent() && treeRows[cursorPos.row].depth === 0) zoomOut();
      return;
    }

    moveCursor(e.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', e.shiftKey);
  };

  const handleTableMouseDownCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!e.shiftKey || e.button !== 0) return;
    if (!(e.target instanceof HTMLElement)) return;
    if (!e.target.closest('[data-key]')) return;
    if (e.target.closest('input, textarea, select, button, [contenteditable], [role="textbox"]')) return;

    e.preventDefault();
    window.getSelection()?.removeAllRanges();
  }, []);

  // Drag-select body cells; Ctrl/Cmd-drag adds the range to the current selection.
  const suppressNextClickRef = useRef(false);

  const handleTableMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.shiftKey || e.button !== 0) return;
    const key = dragSelectKeyFromTarget(e.target);
    if (!key) return;
    beginDrag(key, e.ctrlKey || e.metaKey);
    const onMouseUp = () => {
      window.removeEventListener('mouseup', onMouseUp);
      if (!endDrag()) return;
      // A click may still fire on the start cell (mouse back where it began); don't let it toggle/reset.
      suppressNextClickRef.current = true;
      setTimeout(() => { suppressNextClickRef.current = false; }, 0);
    };
    window.addEventListener('mouseup', onMouseUp);
  }, [beginDrag, endDrag]);

  const handleTableMouseOver = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    const key = dragSelectKeyFromTarget(e.target);
    if (key && extendDrag(key)) window.getSelection()?.removeAllRanges();
  }, [extendDrag]);

  const handleTableClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressNextClickRef.current) return;
    suppressNextClickRef.current = false;
    e.stopPropagation();
  }, []);

  const restoreEditCursor = useCallback((rowIndex: number, editedId: string) => {
    // A value's note is edited over its cell: the cursor goes back to that cell.
    const colId = columnOfValueNoteField(editedId) ?? editedId;
    const key = cellKey(rowIndex, colId);
    setSelectedKeys([key]);
    const colIdx = selectableColumns.findIndex((c) => c.id === colId);
    if (colIdx >= 0) setCursorPos({ row: rowIndex, col: colIdx });
  }, [setSelectedKeys, setCursorPos, selectableColumns, cellKey]);

  const handleCellWriteError = useCallback((rowId: string, err: unknown) => {
    if (isRowDeletedError(err)) {
      removeLocalRow(rowId);
      toast.warning('This row was deleted (maybe in another window); the edit was not saved.');
      return;
    }
    showProblem('Could not save cell edit', err);
  }, [removeLocalRow]);

  /** Write a cell through the sync queue (local first, counted in the sync indicator). */
  /** One matrix cell (row × instance): its own queued op, so other cells of the row never conflict. */
  const persistMatrixValue = useCallback((rowId: string, colId: string, cell: MatrixCell, value: unknown) => {
    if (!api) return;
    setRows((prev) => prev.map((row) => (String(row['id'] ?? '') === rowId ? withMatrixValue(row, cell, value) : row)));
    flashCell(rowId, colId);
    api.setMatrixCell(tableId, rowId, cell.columnId, cell.instanceId, value)
      .catch((err: unknown) => handleCellWriteError(rowId, err));
  }, [api, tableId, flashCell, handleCellWriteError]);

  /** The latest writeCellValue (undo steps outlive the render that recorded them). */
  const writeCellValueRef = useRef<(rowId: string, colId: string, value: unknown, base?: unknown, formula?: string) => void>(() => {});

  /** Undo step for a cell edit: the value before comes back (merged, like any text edit, with edits made since). */
  const pushCellUndo = useCallback((rowId: string, colId: string, before: unknown, after: unknown, row: DataRow | undefined, formula?: string) => {
    const formulaBefore = formulaOfCell(row, colId);
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null) && formulaBefore === formula) return;
    const title = row ? `"${rowTitle(row)}"` : 'a node';
    const notedColumnId = columnOfValueNoteField(colId);
    const column = allLeafColumns.find((candidate) => candidate.id === (notedColumnId ?? colId))?.label ?? 'a cell';
    undoHistory.push({
      label: colId === FULL_NAME_COL_ID ? `Rename ${title}` : `Edit ${notedColumnId ? 'the note on ' : ''}${column} of ${title}`,
      undo: () => writeCellValueRef.current(rowId, colId, before ?? null, after, formulaBefore),
      redo: () => writeCellValueRef.current(rowId, colId, after, before ?? null, formula),
    });
  }, [allLeafColumns, undoHistory]);

  /**
   * `base`: the value when editing started (default: the one on screen). An edit made meanwhile elsewhere is
   * merged (texts) or kept beside this one until someone chooses (see cellConflict).
   * `formula`: what the value was calculated from, when a formula was typed.
   */
  const writeCellValue = useCallback((rowId: string, colId: string, value: unknown, base?: unknown, formula?: string) => {
    if (!api) return;
    const matrixCell = allLeafColumns.find((candidate) => candidate.id === colId)?.matrix;
    const previousRow = rowsRef.current.find((row) => String(row['id'] ?? '') === rowId);
    pushCellUndo(rowId, colId, matrixCell ? matrixValueOf(previousRow, matrixCell) : previousRow?.[colId], value, previousRow, formula);
    if (matrixCell) {
      persistMatrixValue(rowId, colId, matrixCell, value);
      return;
    }
    if (columnsSetupForTableId) {
      const descendants = colId === VISIBLE_COL_ID ? [...descendantIds(rowsRef.current, rowId)] : [];
      const rowById = new Map(rowsRef.current.map((r) => [String(r['id'] ?? ''), r]));
      const leafTargets = descendants.filter((id) => relationshipIds(rowById.get(id), PARENT_CHILD_FIELD_ID).length === 0);
      const targetRowIds = leafTargets.length > 0 ? leafTargets : [rowId];
      const updatedIds = new Set([rowId, ...descendants]);
      const widthPx = colId === WIDTH_COL_ID ? parseCssLength(value) : undefined;
      const shown = widthPx !== undefined ? formatPx(widthPx) : value;
      setRows((prev) => prev.map((row) => (updatedIds.has(String(row['id'] ?? '')) ? { ...row, [colId]: shown } : row)));
      flashCell(rowId, colId);
      Promise.all(targetRowIds.map((targetId) => applyColumnSetupCellEdit(api, columnsSetupForTableId, targetId, colId, value, targetCustomColsRef.current)))
        .then((results) => {
          const updatedCols = results.filter((r): r is ApiCustomColumn[] => Array.isArray(r)).pop();
          if (updatedCols) targetCustomColsRef.current = updatedCols;
        })
        .catch((err: unknown) => {
          showProblem('Could not update column setup', err);
          setRetryKey((k) => k + 1);
        });
      return;
    }
    const formulaField = cellFormulaField(colId);
    const formulaChanged = (previousRow?.[formulaField] ?? null) !== (formula ?? null);
    setRows((prev) => prev.map((row) => String(row['id'] ?? '') === rowId
      ? { ...row, [colId]: value, ...(formulaChanged ? { [formulaField]: formula ?? null } : {}) } : row));
    flashCell(rowId, colId);
    if (colId === PARENT_CHILD_FIELD_ID) {
      // Per-child edits, never the whole list: children added or moved on another device meanwhile stay.
      const next = Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
      const edits = childEditsForList(rowId, previousRow ? relationshipIds(previousRow, PARENT_CHILD_FIELD_ID) : [], next);
      applyChildEdits(api, tableId, edits).catch((err: unknown) => handleCellWriteError(rowId, err));
      return;
    }
    api.upsertCellValue(rowId, colId, value, tableId, base === undefined ? previousRow?.[colId] ?? null : base).catch((err: unknown) => handleCellWriteError(rowId, err));
    if (formulaChanged) {
      api.upsertCellValue(rowId, formulaField, formula ?? null, tableId).catch((err: unknown) => handleCellWriteError(rowId, err));
    }
  }, [api, tableId, columnsSetupForTableId, flashCell, handleCellWriteError, allLeafColumns, persistMatrixValue, pushCellUndo]);
  writeCellValueRef.current = writeCellValue;

  /** Whether a cell takes this value; says why when not (a required one is not left empty). */
  const takesValue = useCallback((rowId: string, colId: string, value: unknown): boolean => {
    const row = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId);
    const column = allLeafColumns.find((candidate) => candidate.id === colId);
    if (!row || !column?.required) return true;
    const reason = whyNotEmptied(column, row, column.matrix ? withMatrixValue(row, column.matrix, value) : { ...row, [colId]: value }, hasAttribute);
    if (reason) toast.warning(reason, { id: 'required-value' });
    return reason === null;
  }, [allLeafColumns, hasAttribute]);

  /** Saves a cell's new value, as someone changed it (undoing one goes straight to writeCellValue); false: refused, and said why. */
  const persistCellValue = useCallback((rowId: string, colId: string, value: unknown, base?: unknown, formula?: string): boolean => {
    if (!takesValue(rowId, colId, value)) return false;
    writeCellValue(rowId, colId, value, base, formula);
    return true;
  }, [takesValue, writeCellValue]);

  // A picture shown in a cell was resized by its corner: its new width goes into the cell's text.
  useImageResized((rowId, columnId, { fileId, index, width }) => {
    const value = rowsRef.current.find((row) => String(row['id'] ?? '') === rowId)?.[columnId];
    if (typeof value !== 'string') return false;
    if (!isCellEditable(columnId, rowId)) { explainLocked(columnId, rowId); return false; }
    persistCellValue(rowId, columnId, withImageWidth(value, fileId, index, width));
    return true;
  });

  /** Cells changed in two ways at once, waiting for someone to choose. */
  const conflicts = useMemo(() => conflictsIn(rows), [rows]);

  /** Sets the values in conflict of a cell (null: settled); undoable. */
  const setCellConflict = useCallback((rowId: string, colId: string, before: unknown, after: unknown) => {
    const field = cellConflictField(colId);
    const write = (value: unknown) => {
      setRows((prev) => prev.map((row) => (String(row['id'] ?? '') === rowId ? { ...row, [field]: value } : row)));
      api?.upsertCellValue(rowId, field, value, tableId).catch((err: unknown) => handleCellWriteError(rowId, err));
    };
    write(after);
    undoHistory.push({ label: 'Settle a conflict', undo: () => write(before), redo: () => write(after) });
  }, [api, tableId, handleCellWriteError, undoHistory]);

  /** The value to keep was picked: the cell holds it, and the mark goes (the other values stay in the history). */
  const settleConflict = useCallback((conflict: CellConflict, value: unknown) => {
    const { rowId, columnId, options } = conflict;
    const row = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId);
    undoHistory.group('Settle a conflict', () => {
      if (!options.some((option) => option.shown && option.value === value)) {
        persistCellValue(rowId, columnId, value ?? (columnId === FULL_NAME_COL_ID ? '' : null));
      }
      setCellConflict(rowId, columnId, row?.[cellConflictField(columnId)] ?? null, null);
    });
  }, [persistCellValue, setCellConflict, undoHistory]);

  /** User edit: also keeps the cursor on the edited cell. */
  /** Setting "Warn when a value breaks a rule": a short message as the edit is saved (the cell is marked anyway). */
  const warnIfRuleBroken = useCallback((rowIndex: number, colId: string, value: unknown) => {
    if (!settings$.value.ruleWarnings || !cellRules.hasRules) return;
    const treeRow = treeRows[rowIndex];
    const col = allLeafColumns.find((candidate) => candidate.id === colId);
    if (!treeRow || !col) return;
    const failures = cellRules.failuresOf({ ...treeRow, row: { ...treeRow.row, [colId]: value } }, col);
    if (failures.length) toast.warning(`${col.label}: ${describeFailures(failures)}`, { id: `rule-warning:${colId}` });
  }, [allLeafColumns, cellRules, treeRows]);

  const saveCellValue = useCallback((rowIndex: number, rowId: string, colId: string, value: unknown, base?: unknown, formula?: string) => {
    restoreEditCursor(rowIndex, colId);
    if (persistCellValue(rowId, colId, value, base, formula)) warnIfRuleBroken(rowIndex, colId, value);
  }, [restoreEditCursor, persistCellValue, warnIfRuleBroken]);

  /**
   * The edit just saved or cancelled: moving focus back to the table blurs the editor before it is gone, and that
   * blur must not save it a second time, nor save what Escape threw away.
   */
  const closedEditRef = useRef<EditingCell | null>(null);
  /** What is typed in the open editor, so an editor re-created mid-edit (its row moved) gets it back. */
  const editDraftRef = useRef<{ edit: EditingCell; text: string } | null>(null);

  const parseEditorValue = useCallback((colId: string, text: string, base: string): ParsedEditorValue => {
    // A value's note: rich text whatever the value's type (an emptied one: none), merged with edits made meanwhile.
    if (columnOfValueNoteField(colId)) return { ok: true, value: storedValueNote(text), base };
    const col = allLeafColumns.find((candidate) => candidate.id === colId);
    const calculated = col ? parseCellFormula(col, text) : null;
    if (calculated) {
      if (calculated.ok) return calculated;
      toast.warning(`${text.trim()}: ${calculated.reason}`, { id: 'cell-formula-invalid' });
      return { ok: false };
    }
    if (col && isTriangularTypes(col.types)) {
      const parsed = parseTriangular(text);
      if (!parsed.ok) {
        toast.warning(parsed.error, { id: 'triangular-cell-invalid' });
        return { ok: false };
      }
      return { ok: true, value: parsed.value };
    }
    if (col && isTimestampColumn(col)) {
      const parsed = parseTimestampInput(text);
      if (parsed === undefined) {
        toast.warning(`"${text.trim()}" is not a date — try 2026-12-09 14:03, 9.12.2026, today or now`, { id: 'timestamp-cell-invalid' });
        return { ok: false };
      }
      return { ok: true, value: parsed };
    }
    if (col && isNumberColumn(col)) {
      const parsed = parseNumberInput(text);
      if (!parsed.ok) {
        toast.warning(parsed.reason, { id: 'number-cell-invalid' });
        return { ok: false };
      }
      return { ok: true, value: parsed.value };
    }
    // Text edits carry their original value so concurrent changes can be merged.
    return { ok: true, value: text, base };
  }, [allLeafColumns]);

  /** Saves the open editor's text; false when a typed value is invalid. */
  const commitEdit = useCallback((): boolean => {
    if (!editingCell || closedEditRef.current === editingCell) return true;
    const { rowIndex, rowId, colId, value, stored } = editingCell;
    const committed = cellEditorRef.current ? editorValue(cellEditorRef.current) : value;
    // Nothing typed: leave the cell as it was (no local change, nothing queued or sent).
    if (unchangedEdit(committed, value)) {
      setEditingCell(null);
      restoreEditCursor(rowIndex, colId);
      return true;
    }
    const parsed = parseEditorValue(colId, committed, value);
    if (!parsed.ok || !takesValue(rowId, colId, parsed.value)) return false;
    closedEditRef.current = editingCell;
    setEditingCell(null);
    saveCellValue(rowIndex, rowId, colId, parsed.value, stored === undefined ? parsed.base : stored, parsed.formula);
    return true;
  }, [editingCell, parseEditorValue, takesValue, saveCellValue, restoreEditCursor]);

  const saveEditInPlace = useCallback((): boolean => {
    if (!editingCell || closedEditRef.current === editingCell) return true;
    const { rowIndex, rowId, colId, value, stored } = editingCell;
    const committed = cellEditorRef.current ? editorValue(cellEditorRef.current) : value;
    if (unchangedEdit(committed, value)) {
      setEditorTyped(false);
      return true;
    }
    const parsed = parseEditorValue(colId, committed, value);
    if (!parsed.ok) return false;
    if (!persistCellValue(rowId, colId, parsed.value, stored === undefined ? parsed.base : stored, parsed.formula)) return false;
    warnIfRuleBroken(rowIndex, colId, parsed.value);
    const nextEdit = { ...editingCell, value: committed, stored: parsed.value };
    editDraftRef.current = { edit: nextEdit, text: committed };
    setEditingCell(nextEdit);
    setEditorTyped(false);
    return true;
  }, [editingCell, parseEditorValue, persistCellValue, warnIfRuleBroken]);

  /** The slideshow from the cursor's node: of the selected nodes when several are, else of all the view's. */
  const slideshowAddress = useSlideshowAddress({
    tableId, ready: treeRows.length > 0 && !isColumnsSetup, isOpen: slideshow !== null,
    open: (rowId) => setSlideshow({ startId: rowId, rowIds: null }),
    close: () => setSlideshow(null),
  });
  const openSlideshow = () => {
    const selected = selectedTreeRowIds();
    const startId = cursorPos ? treeRows[cursorPos.row]?.rowId ?? null : null;
    setSlideshow({ startId, rowIds: selected.length > 1 ? selected : null });
    slideshowAddress.opened(startId);
  };

  /** What the open slideshow shows: its nodes (with where they are) and the name column (even when hidden). */
  const slideshowView = useMemo(() => {
    if (!slideshow) return null;
    const nameColumn = allLeafColumns.find((column) => column.id === FULL_NAME_COL_ID);
    if (!nameColumn) return null;
    const rowById = new Map(rows.map((row) => [String(row['id'] ?? ''), row]));
    const wanted = slideshow.rowIds && new Set(slideshow.rowIds);
    // Above the view's top level: where a match sits, or (zoomed) the zoomed node and its ancestors.
    return { nameColumn, slides: slidesOf(treeRows, rowById, (rowId) => ancestorPathOf.get(rowId) ?? zoomPath, wanted) };
  }, [slideshow, allLeafColumns, rows, treeRows, ancestorPathOf, zoomPath]);

  /** Back from the slideshow: the cursor on the node shown last, when the view shows it. */
  const closeSlideshow = (rowId: string | null) => {
    setSlideshow(null);
    // Once the address is back where it was before the slideshow: the cursor's cell then adds its own entry after it.
    void slideshowAddress.closed().then(() => {
      if (rowId && treeRowsRef.current.some((treeRow) => treeRow.rowId === rowId)) putCursorOnRow(rowId);
      else wrapperRef.current?.focus({ preventScroll: true });
    });
  };

  /** Cells the slideshow edits as text: as the table's editor would (not files, links, yes/no or stars). */
  const editsAsTextInSlide = (rowId: string, column: Column): boolean =>
    isCellEditable(column.id, rowId) && column.id !== CLASSES_COL_ID
    && !isRatingColumn(column) && !isFileColumn(column) && !isBooleanColumn(column) && !isReferenceColumn(column);

  /** A slideshow's edit of a cell, saved as the table's editor saves it. */
  const saveSlideText = (rowId: string, column: Column, text: string, startText: string, stored: unknown): SlideSave => {
    if (unchangedEdit(text, startText)) return { ok: true, stored };
    const parsed = parseEditorValue(column.id, text, startText);
    if (!parsed.ok || !persistCellValue(rowId, column.id, parsed.value, stored, parsed.formula)) return { ok: false };
    return { ok: true, stored: parsed.value };
  };

  const cancelEdit = useCallback(() => {
    if (!editingCell) return;
    closedEditRef.current = editingCell;
    const { rowIndex, colId } = editingCell;
    setEditingCell(null);
    restoreEditCursor(rowIndex, colId);
  }, [editingCell, restoreEditCursor]);

  /** The values the edited cell's rule allows (`in a|b|c`, its column's rule first), offered under the editor. */
  const editingRuleOptions = useMemo(() => {
    if (!editingCell) return null;
    return ruleOptions(allLeafColumns.find((col) => col.id === editingCell.colId)?.validation ?? legacyColumnRule(viewRules, editingCell.colId))
      ?? ruleOptions(viewRule(viewRules, 'all', 'all')) ?? ruleOptions(viewRule(viewRules, 'row', editingCell.rowId));
  }, [editingCell, viewRules, allLeafColumns]);

  /** An allowed value picked under the editor: saved as if typed. */
  const pickRuleOption = useCallback((option: string) => {
    const editor = cellEditorRef.current;
    if (!editor) return;
    editor.textContent = option;
    if (commitEdit()) wrapperRef.current?.focus({ preventScroll: true });
  }, [commitEdit]);

  const handleClassEditorConfirm = useCallback(async (
    rowId: string,
    selectedIds: string[],
    newClasses: RowClass[],
  ) => {
    if (!api) return;
    setClassEditorState(null);
    const node = rowsRef.current.find((row) => String(row['id'] ?? '') === rowId);
    if (node && !classRules.told(whyNotClasses(nesting, node, selectedIds, rowsRef.current))) return;
    setRows((prev) => prev.map((row) =>
      String(row['id'] ?? '') === rowId ? { ...row, [CLASSES_COL_ID]: selectedIds } : row,
    ));
    setRowClasses((prev) => [
      ...prev.filter((existing) => !newClasses.some((created) => created.id === existing.id)),
      ...newClasses,
    ]);
    for (const cls of newClasses) {
      try {
        await api.createRowClass('classes', cls.id, cls.name, cls.color);
      } catch (err) {
        showProblem(`Could not create class "${cls.name}"`, err);
      }
    }
    try {
      await api.setRowClasses(tableId, rowId, selectedIds);
      flashCell(rowId, CLASSES_COL_ID);
    } catch (err) {
      showProblem('Could not save row classes', err);
    }
  }, [api, tableId, flashCell, nesting, classRules.told]);

  // Belt-and-suspenders: if selectedKeys was cleared in the same batch as setEditingCell(null)
  // (e.g. by the onClick→dblclick toggle race), restore it in a separate effect batch.
  const prevEditingCellRef = useRef(editingCell);
  useEffect(() => {
    const prev = prevEditingCellRef.current;
    prevEditingCellRef.current = editingCell;
    if (prev && !editingCell) {
      restoreEditCursor(prev.rowIndex, prev.colId);
    }
  }, [editingCell, restoreEditCursor]);

  /** Cell the view last scrolled to: re-selecting the same cell (e.g. after an edit) must not move the scroll. */
  const lastScrolledKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!cursorPos) return;
    const key = cursorToKeyFn(cursorPos);
    if (!key) return;
    const el = wrapperRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`);
    const cursorMoved = key !== lastScrolledKeyRef.current;
    lastScrolledKeyRef.current = key;
    if (cursorMoved) el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // Compensate for sticky headers/columns that scrollIntoView doesn't know about.
    const wrap = wrapperRef.current;
    if (el && wrap && cursorMoved) {
      const elRect = el.getBoundingClientRect();

      // Vertical: header rows are sticky with measured row offsets, so take the
      // max bottom across all th cells after layout.
      const allThs = Array.from(wrap.querySelectorAll('thead th'));
      const headerBottom = allThs.reduce((max, th) => Math.max(max, th.getBoundingClientRect().bottom), 0);
      // A header cell is itself sticky: it never hides under the header.
      if (!el.closest('thead') && elRect.top < headerBottom) {
        wrap.scrollTop -= headerBottom - elRect.top;
      }

      // Horizontal: frozen columns are position:sticky;left:X. Find the rightmost frozen-column
      // right edge in any row (use the first tbody row's sticky cells for a stable measurement).
      const frozenCells = Array.from(wrap.querySelectorAll('tbody tr:first-child td.sticky-col'));
      const frozenRight = frozenCells.reduce((max, td) => Math.max(max, td.getBoundingClientRect().right), 0);
      // A cell in a frozen column is itself sticky: it never hides behind the frozen columns.
      if (!el.closest('.sticky-col') && frozenRight > 0 && elRect.left < frozenRight) {
        wrap.scrollLeft -= frozenRight - elRect.left;
      }
    }
    // Update URL hash: #rowId--colId (skip for virtual columns)
    if (key.startsWith('cell:') && !slideshowOpenRef.current && !slideOfSearch(window.location.search)) {
      const parts = key.split(':');
      const ri = rowIndexOfKey(key);
      const colId = parts.slice(2).join(':');
      if (colId !== ADD_COL_VIRTUAL_ID) {
        const row = treeRows[ri]?.row;
        if (row) {
          const rowId = String(row['id'] ?? '');
          const hash = `#${encodeURIComponent(rowId)}--${encodeURIComponent(colId)}`;
          appliedHashRef.current = hash.slice(1);
          const targetUrl = tableId === TABLES_TABLE_ID
            ? `${keepFilterParams(nodeAddress(TABLES_TABLE_PATH, zoomRowId), window.location.search)}${hash}`
            : hash;
          const target = new URL(targetUrl, window.location.href);
          // Cell selection is navigation: Back should return to the previously selected cell.
          if (target.hash !== window.location.hash) {
            window.history.pushState(null, '', targetUrl);
            setLinkedRowId(null);
          } else if (target.href !== window.location.href) {
            window.history.replaceState(null, '', targetUrl);
          }
        }
      }
    }
  }, [cursorPos, treeRows]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * A cell link (#rowId--colId) that is new — page load, a pasted link, Back — selects that cell once its row is
   * loaded. Links the cursor writes itself, or already applied, are skipped: re-applying on every row change would
   * replace the user's selection (e.g. after completing nodes).
   */
  const appliedHashRef = useRef<string | null>(null);
  const [hashChanges, setHashChanges] = useState(0);
  useEffect(() => {
    const onHashChange = () => setHashChanges((n) => n + 1);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash.slice(1);
    if (!hash || hash === appliedHashRef.current) return;
    if (hash.startsWith('column:')) {
      const targetColId = decodeURIComponent(hash.slice('column:'.length));
      if (!targetColId) return;
      if (hiddenSet.has(targetColId)) {
        appliedHashRef.current = hash;
        setPendingSearchColumnId(targetColId);
        return;
      }
      const headerKey = leafHeaderKey.get(targetColId);
      if (!headerKey) return;
      appliedHashRef.current = hash;
      selectKey(headerKey, false);
      return;
    }
    const sepIdx = hash.indexOf('--');
    if (sepIdx < 0) return;
    const targetRowId = decodeURIComponent(hash.slice(0, sepIdx));
    const targetColId = decodeURIComponent(hash.slice(sepIdx + 2));
    const ri = treeRows.findIndex((r) => r.rowId === targetRowId);
    setLinkedRowId(ri < 0 ? targetRowId : null);
    if (ri < 0) return; // its row is not loaded (yet), or left out by the filters (LeftOutRows says so)
    appliedHashRef.current = hash;
    const bodyKey = cellKey(ri, targetColId);
    const el = wrapperRef.current?.querySelector(`[data-key="${CSS.escape(bodyKey)}"]`);
    el?.scrollIntoView({ block: 'center', inline: 'nearest' });
    selectKey(bodyKey, false);
  }, [treeRows, hashChanges, hiddenSet, leafHeaderKey, selectKey, cellKey]);

  const handleSort = (col: string, dir: 'asc' | 'desc') => {
    const column = allLeafColumns.find((c) => c.id === col);
    const colType = column?.filterType ?? column?.types?.[0];
    setSort({ col, dir, colType });
    setThenBy((prev) => prev.filter((level) => level.col !== col));
    setPage(1);
    closeColumnMenu();
  };
  /** The sort button's tooltip: how the column sorts the rows, and what a click does. */
  const sortButtonTitle = (column: Column): string => {
    const level = sortLevelOf(sort, thenBy, column.id);
    const how = (level === 1 ? sort.dir : thenBy[level - 2]?.dir) === 'asc' ? 'ascending' : 'descending';
    return level === 1
      ? `Sorted ${how}${thenBy.length > 0 ? ' first' : ''}; click to reverse`
      : `Then sorted ${how} (sort level ${level}); click to reverse`;
  };
  /** Sorts also by `col` where the levels before tie ("then by"), or changes its direction there. */
  const handleThenBy = (col: string, dir: SortDirection) => {
    const column = allLeafColumns.find((c) => c.id === col);
    setThenBy((prev) => withThenBy(sort, prev, { col, dir, colType: column?.filterType ?? column?.types?.[0] }));
    setPage(1);
    closeColumnMenu();
  };
  /** Stops sorting by `col`: the next level becomes the first; with none left, manual order. */
  const removeFromSort = (col: string) => {
    const left = withoutSortColumn(sort, thenBy, col);
    setSort(left ? left.primary : { ...MANUAL_ORDER_SORT });
    setThenBy(left ? left.thenBy : []);
    setPage(1);
    closeColumnMenu();
  };

  /** One filter set, or removed (null): in its column's menu, by its chip's ✕, by picking nodes. */
  const setFilter = useCallback((param: string, value: string | null) => {
    setFilters((prev) => withFilter(prev, param, value));
    setPage(1);
  }, []);

  /** Every filter removed ("Clear all" next to the chips, "Show all" under the rows). */
  const clearAllFilters = () => {
    setFilters({});
    setPage(1);
  };

  /** A #tag or @mention clicked: only the nodes that have it (Workflowy); its chip below says so and removes it. */
  const filterByTag = useCallback((tag: string) => setFilter('q', tag), [setFilter]);

  /** The filters of a column, for its menu; undefined where there is nothing to filter. */
  const columnFilterSection = (column: Column, isLeaf: boolean) => {
    const takesNotes = isLeaf && takesValueNotes(column);
    // What can't be sorted by the server (calculated values, a matrix's cells) can't be filtered there by value either.
    const filtered = isSortableColumn(column, isLeaf) ? column : { id: column.id };
    if (!takesNotes && !colFilterParam(filtered)) return undefined;
    return (
      <ColumnFilterSection
        key={column.id}
        column={filtered}
        filters={filters}
        onFilter={setFilter}
        onDone={closeColumnMenu}
        takesNotes={takesNotes}
        hasNotes={takesNotes && rows.some((row) => valueNoteOf(row, column.id) !== undefined)}
        onChooseNodes={(anchor) => { closeColumnMenu(); setReferenceFilter({ colId: column.id, anchor }); }}
        chosenNodes={filters[column.id] && filterValueLabel(column.id, filters[column.id])}
      />
    );
  };

  const {
    columnNames, hideColumns, showColumn, setRowNumbersShown, setAddColumnShown, showAllColumns,
    canHideAllExceptTree, hideAllExceptTree,
  } = useColumnVisibility({
    api, access: access.ofTable, allLeafColumns, visibleLeafColumns, treeColumnId, hiddenColumns, setHiddenColumns, setDeletingCols,
    showRowNumbers, setShowRowNumbers, showAddColumn, setShowAddColumn, undoHistory,
    closeMenus: () => { closeColumnMenu(); setRowNumberHeaderMenu(null); setAddColumnMenu(null); },
    persistHidden: isColumnsSetup ? undefined : persistDeviceHidden,
  });
  /** The columns a header stands for: itself, or all in the group. */
  const leafIdsOf = (columnId: string): string[] => {
    const inGroup = allLeafColumns.filter((column) => column.id !== columnId && columnLineage(customColumns, column.id).includes(columnId));
    return inGroup.length > 0 ? inGroup.map((column) => column.id) : [columnId];
  };
  /** A drop on a group header, or on the middle of a column header, puts the dragged column into a group; the edges reorder. */
  const dropsIntoGroup = (e: React.DragEvent, isLeaf: boolean) => {
    if (!isLeaf) return true;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    return relX > 0.3 && relX < 0.7;
  };

  /** A column's name as on screen (its id only when it has no other). */
  const columnTitleOf = (columnId: string): string => shownColumnLabel(columnId) ?? allLeafColumns.find((column) => column.id === columnId)?.label ?? columnId;
  /** A column's name as shown (groups too), else its stored title. */
  const shownColumnLabel = (columnId: string): string | undefined => allColumnsForSelection.find((candidate) => candidate.id === columnId)?.label
    ?? customColumns.find((candidate) => candidate.id === columnId)?.title ?? undefined;
  const filtersInWords = (some: Filters) => activeFilters(some, (columnId) => shownColumnLabel(columnId) ?? columnId, filterValueLabel);
  const filterChips = filtersInWords(filters);
  const { isSavedGroup, placeColumnInTree, moveColumnsIntoNewGroup, moveColumnIntoGroup, saveColumnPlaceBefore, renameGroupColumn } = useColumnTreeEdits({
    api, tableId, customColumns, setCustomColumns, columnNames,
    columnLabel: (columnId) => shownColumnLabel(columnId) ?? columnId,
  });

  /** A column reorder as an undo step: undo puts back the order before, redo runs the reorder again. */
  const reorderUndoably = (label: string, reorder: () => void) => {
    const before = allLeafColumns.map((col) => col.id);
    reorder();
    undoHistory.push({ label, undo: () => restoreColumnOrder(before), redo: reorder });
  };
  const openAddColumnDialog = useCallback((groupId?: string) => {
    if (!access.allow('edit')) return;
    const targetColumns = targetCustomColsRef.current;
    setAddColGroupId(groupId ?? null);
    setAddColAfter(isColumnsSetup
      ? targetColumns[targetColumns.length - 1]?.id ?? ''
      : allLeafColumns[allLeafColumns.length - 1]?.id ?? '');
    closeColumnMenu();
  }, [access, allLeafColumns, isColumnsSetup]);
  const openAddColumnMenuAt = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setAddColumnMenu({ top: e.clientY + window.scrollY, left: e.clientX + window.scrollX });
  };

  const closeGlobalSearch = useCallback(() => {
    setIsGlobalSearchOpen(false);
    wrapperRef.current?.focus({ preventScroll: true });
  }, []);

  const selectSearchCell = useCallback((rowIndex: number, columnId: string | null) => {
    const selectedColumnId = columnId && visibleLeafColumns.some((col) => col.id === columnId)
      ? columnId
      : visibleLeafColumns[0]?.id;
    if (!selectedColumnId) return;
    selectKey(cellKey(rowIndex, selectedColumnId), false);
  }, [selectKey, visibleLeafColumns, cellKey]);

  /** A recently used node: the cursor on it where the table shows it, else opened (zoomed into, as links do). */
  const goToRecentNode = (rowId: string) => {
    const rowIndex = treeRows.findIndex((shown) => shown.rowId === rowId);
    closeGlobalSearch();
    if (rowIndex >= 0) selectSearchCell(rowIndex, FULL_NAME_COL_ID);
    else zoomIntoRow(rowId);
  };

  const activateGlobalSearchResult = (result: GlobalSearchResult) => {
    if (result.tableId !== tableId || (isColumnsSetup && globalSearchScope === 'all-tables')) {
      closeGlobalSearch();
      onNavigateSearchTarget({
        tableId: result.tableId,
        rowId: result.kind === 'column' ? null : result.rowId,
        columnId: result.columnId,
        query: globalSearchTerm,
        opensNode: result.kind === 'recent-row' || (result.kind === 'all-row' && result.opensNode),
      });
      return;
    }

    if (result.kind === 'recent-row' || (result.kind === 'all-row' && result.opensNode)) {
      goToRecentNode(result.rowId);
      return;
    }

    if (result.kind === 'column') {
      if (hiddenSet.has(result.columnId)) showColumn(result.columnId);
      setPendingSearchColumnId(result.columnId);
      closeGlobalSearch();
      return;
    }

    if (result.kind === 'displayed-row') {
      selectSearchCell(result.rowIndex, result.columnId);
      closeGlobalSearch();
      return;
    }

    setPendingSearchTarget({ rowId: result.rowId, columnId: result.columnId });
    setFilters((prev) => globalSearchScope === 'all-tables' ? { q: globalSearchTerm } : { ...prev, q: globalSearchTerm });
    setPage(1);
    closeGlobalSearch();
  };

  useEffect(() => {
    if (!pendingSearchColumnId) return;
    if (hiddenSet.has(pendingSearchColumnId)) {
      showColumn(pendingSearchColumnId);
      return;
    }
    const headerKey = leafHeaderKey.get(pendingSearchColumnId);
    if (!headerKey) return;
    selectKey(headerKey, false);
    setPendingSearchColumnId(null);
  }, [hiddenSet, leafHeaderKey, pendingSearchColumnId, selectKey, showColumn]);

  useEffect(() => {
    if (!pendingSearchTarget) return;
    const rowIndex = treeRows.findIndex((row) => row.rowId === pendingSearchTarget.rowId);
    if (rowIndex < 0) return;
    if (pendingSearchTarget.columnId && hiddenSet.has(pendingSearchTarget.columnId)) {
      showColumn(pendingSearchTarget.columnId);
      return;
    }
    selectSearchCell(rowIndex, pendingSearchTarget.columnId);
    setPendingSearchTarget(null);
  }, [hiddenSet, pendingSearchTarget, treeRows, selectSearchCell, showColumn]);

  /** Rows hidden on this page and where they were, to show them again at once (undo). */
  const hiddenRowsRef = useRef(new Map<string, { row: DataRow; index: number }>());
  const hideRowsNow = useCallback((rowIds: string[]) => {
    if (!api) return;
    rowsRef.current.forEach((row, index) => {
      const id = String(row['id'] ?? '');
      if (rowIds.includes(id)) hiddenRowsRef.current.set(id, { row, index });
    });
    rowIds.forEach((id) => api.addHiddenRow(id, access.of(id)));
    setHiddenRowIds((prev) => new Set([...prev, ...rowIds]));
    setRows((prev) => prev.filter((r) => !rowIds.includes(String(r['id'] ?? ''))));
  }, [api, access]);
  /** Hidden rows come back where they were; those hidden before this page was opened are read from the store. */
  const showRowsNow = useCallback((rowIds: string[]) => {
    if (!api) return;
    rowIds.forEach((id) => api.removeHiddenRow(id));
    setHiddenRowIds((prev) => new Set([...prev].filter((id) => !rowIds.includes(id))));
    const known = rowIds.flatMap((id) => hiddenRowsRef.current.get(id) ?? []).sort((a, b) => a.index - b.index);
    rowIds.forEach((id) => hiddenRowsRef.current.delete(id));
    setRows((prev) => {
      const shown = new Set(prev.map((row) => String(row['id'] ?? '')));
      const next = [...prev];
      for (const { row, index } of known) if (!shown.has(String(row['id'] ?? ''))) next.splice(index, 0, row);
      return next;
    });
    if (known.length < rowIds.length) setRetryKey((key) => key + 1);
  }, [api]);
  const hideRows = useCallback((rowIds: string[]) => {
    hideRowsNow(rowIds);
    if (rowIds.length === 0) return;
    undoHistory.push({ label: `Hide ${rowIds.length === 1 ? 'a row' : `${rowIds.length} rows`}`, undo: () => showRowsNow(rowIds), redo: () => hideRowsNow(rowIds) });
  }, [hideRowsNow, showRowsNow, undoHistory]);

  const openCellTarget = useCallback((target: CellTarget) => {
    if (tableId !== TABLES_TABLE_ID || !OPENABLE_TABLE_CELL_COLUMNS.has(target.colId)) return;
    onRowClick?.(target.rowId);
  }, [onRowClick, tableId]);

  /** Rows whose manual-order key this client just asked the server for: its answer must not re-sort the page. */
  const ownPlacementsRef = useRef(new Set<string>());

  /** Put a top-level row after/before rows: one queued op; the server computes the key. */
  const placeTopLevelRow = useCallback((rowId: string, afterId: string, beforeId: string) => {
    if (!api) return;
    ownPlacementsRef.current.add(rowId);
    api.placeRow(tableId, rowId, afterId, beforeId)
      .catch((err: unknown) => logger.error({ err, rowId }, 'place row failed to queue'));
  }, [api, tableId]);

  /**
   * After a move or a paste, the cursor and focus follow the node to where it now shows (under `parentId` when given;
   * the column stays, the tree column when there was no cursor); `alsoSelectedIds` (more nodes moved or pasted with it)
   * are selected too. Waits for the node to show (a parent unfolding, rows arriving), up to CURSOR_WAIT_MS.
   * Selecting scrolls it into view.
   */
  const putCursorOnRow = useCallback((rowId: string, parentId?: string, alsoSelectedIds: string[] = []) => {
    const startedAt = performance.now();
    const put = () => {
      const shown = treeRowsRef.current;
      const index = shown.findIndex((candidate) => candidate.rowId === rowId && (parentId === undefined || candidate.parentId === parentId));
      const colId = allColumnsForSelection[cursorPos?.col ?? 0]?.id ?? allColumnsForSelection[0]?.id;
      if (!colId) return;
      if (index < 0) {
        if (performance.now() - startedAt < CURSOR_WAIT_MS) requestAnimationFrame(put);
        else logger.warn({ rowId, parentId }, 'cursor: the node did not show where it went');
        return;
      }
      selectKey(`cell:${shown[index].pathKey}:${colId}`, false);
      const others = new Set(alsoSelectedIds.filter((id) => id !== rowId));
      if (others.size > 0) {
        const otherKeys = shown.filter((candidate) => others.has(candidate.rowId)).map((candidate) => `cell:${candidate.pathKey}:${colId}`);
        setSelectedKeys((keys) => [...keys, ...otherKeys.filter((key) => !keys.includes(key))]);
      }
      wrapperRef.current?.focus({ preventScroll: true });
    };
    setTimeout(put, 0);
  }, [allColumnsForSelection, cursorPos, selectKey, setSelectedKeys]);

  const putCursorOnRowRef = useRef(putCursorOnRow);
  putCursorOnRowRef.current = putCursorOnRow;

  /**
   * Put `itemId` where it was in `target` (the children lists of the parents a move involved), everything else as
   * it is now (see placeAsIn): undo / redo of moves, indents and reorders.
   */
  const placeNodeAsIn = (description: string, itemId: string, target: Map<string, string[]>) => {
    if (!api || isColumnsSetup) return;
    const rowsNow = rowsRef.current;
    const listOf = (parentId: string) => relationshipIds(rowsNow.find((row) => String(row['id'] ?? '') === parentId), PARENT_CHILD_FIELD_ID);
    const lists = placeAsIn(itemId, target, listOf);
    const withLists = (rowList: DataRow[]) => rowList.map((row) => {
      const childIds = lists.get(String(row['id'] ?? ''));
      return childIds ? { ...row, [PARENT_CHILD_FIELD_ID]: childIds } : row;
    });
    // At once too: the next node of the same undo (several moved together) is placed in these lists, not the old.
    rowsRef.current = withLists(rowsRef.current);
    setRows(withLists);
    const parentId = [...lists].find(([, childIds]) => childIds.includes(itemId))?.[0];
    if (parentId) setCollapsedRowIds((prev) => { const next = new Set(prev); next.delete(parentId); return next; });
    // Said in full: the item goes where `lists` has it and leaves the other parents involved, whatever this
    // device's copy of their lists shows (it can lag behind edits still on their way).
    const edits = childEditsForItem(itemId, lists, (listParentId) => (lists.get(listParentId)?.includes(itemId) ? [] : [itemId]));
    applyChildEdits(api, tableId, edits).catch((err: unknown) => showProblem(`Could not ${description.toLowerCase()}`, err));
    putCursorOnRowRef.current(itemId, parentId);
  };
  const placeNodeAsInRef = useRef(placeNodeAsIn);
  placeNodeAsInRef.current = placeNodeAsIn;

  /** The children lists of these parents in `rowList`. */
  const childListsIn = (rowList: DataRow[], parentIds: Iterable<string>) => new Map([...parentIds].map((parentId) => [
    parentId, relationshipIds(rowList.find((row) => String(row['id'] ?? '') === parentId), PARENT_CHILD_FIELD_ID),
  ]));

  /** Undo step for a node's move: back as in `before` (its parents' children lists then), again as in `after`. */
  const pushMoveUndo = useCallback((label: string, itemId: string, before: Map<string, string[]>, after: Map<string, string[]>) => {
    undoHistory.push({
      label,
      undo: () => placeNodeAsInRef.current(`Undo: ${label}`, itemId, before),
      redo: () => placeNodeAsInRef.current(label, itemId, after),
    });
  }, [undoHistory]);

  /** Undo step for a top-level node placed between others (manual order). */
  const pushTopLevelPlaceUndo = (label: string, rowId: string, before: [string, string], after: [string, string]) => {
    const place = (description: string, [afterId, beforeId]: [string, string]) => {
      placeTopLevelRow(rowId, afterId, beforeId);
      setRows((prev) => moveRowInList(prev, rowId, afterId, beforeId));
      putCursorOnRowRef.current(rowId);
    };
    undoHistory.push({ label, undo: () => place(`Undo: ${label}`, before), redo: () => place(label, after) });
  };

  /** Undo step for nodes just added: undo deletes them (into the recycle bin), redo brings them back. */
  const pushCreatedUndo = useCallback((label: string, rowIds: string[]) => {
    const snapshots = new Map<string, DataRow>();
    undoHistory.push({
      label,
      undo: () => {
        for (const rowId of rowIds) {
          const row = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId);
          if (row) snapshots.set(rowId, row);
          removeLocalRow(rowId);
          api?.deleteRow(tableId, rowId).catch((err: unknown) => logger.error({ err, rowId }, 'undo add: could not queue the delete'));
        }
      },
      redo: () => {
        for (const rowId of rowIds) {
          removedRowIdsRef.current.delete(rowId);
          api?.restoreRow(tableId, rowId).catch((err: unknown) => logger.error({ err, rowId }, 'redo add: could not queue the restore'));
        }
        setRows((prev) => {
          const present = new Set(prev.map((row) => String(row['id'] ?? '')));
          return [...prev, ...rowIds.filter((rowId) => !present.has(rowId)).map((rowId) => snapshots.get(rowId)).filter((row): row is DataRow => !!row)];
        });
        setTotal((count) => count + rowIds.length);
      },
    });
  }, [api, tableId, undoHistory, removeLocalRow]);

  /** Remove a node with no name and nothing under it (Backspace in its empty name, outliner style): undoable. */
  const removeEmptyNode = (rowId: string) => {
    const row = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId);
    if (!api || !row) return;
    const label = 'Remove an empty node';
    const remove = () => {
      removeLocalRow(rowId);
      api.deleteRow(tableId, rowId).catch((err: unknown) => logger.error({ err, rowId }, 'remove empty node: could not queue the delete'));
    };
    remove();
    undoHistory.push({
      label,
      undo: () => {
        removedRowIdsRef.current.delete(rowId);
        api.restoreRow(tableId, rowId).catch((err: unknown) => logger.error({ err, rowId }, 'undo remove: could not queue the restore'));
        setRows((prev) => (prev.some((candidate) => String(candidate['id'] ?? '') === rowId) ? prev : [...prev, row]));
        setTotal((count) => count + 1);
      },
      redo: remove,
    });
  };

  /**
   * Place the displayed row `pathKey` at index `to` among its siblings (manual order; `to` counts the final order).
   * Shared by Alt+↑/↓, the row menu, the touch toolbar and drag-and-drop.
   */
  /** The columns setup's own move (see applySetupTreeEdit, defined further down). */
  const applySetupTreeEditRef = useRef<(edit: TreeEdit, description: string) => void>(() => {});
  const moveRowTo = useCallback((pathKey: string, to: number) => {
    if (!api) return;
    const treeRow = treeRows.find((candidate) => candidate.pathKey === pathKey);
    if (!treeRow) return;
    const { rowId } = treeRow;
    if (!access.allow(treeRow.parentId ? 'edit' : access.toPlace, [treeRow.parentId ?? rowId])) return;
    const siblings = siblingTreeRows(treeRows, treeRow);
    const keepCursorOn = (id: string) => putCursorOnRow(id, treeRow.parentId ?? undefined);

    if (treeRow.parentId) {
      // The parent may be the zoomed node, which is loaded but not displayed.
      const parentId = treeRow.parentId;
      const parentRow = rows.find((candidate) => String(candidate['id'] ?? '') === parentId);
      const childIds = planChildPlace(relationshipIds(parentRow, PARENT_CHILD_FIELD_ID), siblings.map((s) => s.rowId), rowId, to);
      if (!parentRow || !childIds) return;
      if (isColumnsSetup) {
        applySetupTreeEditRef.current({ rowId, newParentId: parentId, childLists: new Map([[parentId, childIds]]), topLevelPlacement: null }, 'Reorder row');
        keepCursorOn(rowId);
        return;
      }
      changeRowsAnimated(wrapperRef.current, () => setRows((prev) => prev.map((row) => String(row['id'] ?? '') === parentId ? { ...row, [PARENT_CHILD_FIELD_ID]: childIds } : row)));
      pushMoveUndo(`Reorder "${rowTitle(treeRow.row)}"`, rowId,
        new Map([[parentId, relationshipIds(parentRow, PARENT_CHILD_FIELD_ID)]]), new Map([[parentId, childIds]]));
      applyChildEdits(api, tableId, childEditsForItem(rowId, new Map([[parentId, childIds]]), () => relationshipIds(parentRow, PARENT_CHILD_FIELD_ID)))
        .catch((err: unknown) => showProblem('Could not reorder row', err));
      keepCursorOn(rowId);
      return;
    }

    // Top level: one op "put it after A / before B" (the server computes its key); the view shows manual order.
    const others = siblings.filter((sibling) => sibling.rowId !== rowId);
    if (to < 0 || to > others.length || siblings.indexOf(treeRow) === to) return;
    const afterId = others[to - 1]?.rowId ?? '';
    const beforeId = others[to]?.rowId ?? '';
    if (isColumnsSetup) {
      applySetupTreeEditRef.current({ rowId, newParentId: null, childLists: new Map(), topLevelPlacement: { afterId, beforeId } }, 'Reorder row');
      keepCursorOn(rowId);
      return;
    }
    const was = siblings.indexOf(treeRow);
    pushTopLevelPlaceUndo(`Reorder "${rowTitle(treeRow.row)}"`, rowId,
      [siblings[was - 1]?.rowId ?? '', siblings[was + 1]?.rowId ?? ''], [afterId, beforeId]);
    placeTopLevelRow(rowId, afterId, beforeId);
    if (isManualOrder) {
      changeRowsAnimated(wrapperRef.current, () => setRows((prev) => moveRowInList(prev, rowId, afterId, beforeId)));
    } else {
      // Switch to manual order in place: the rows re-sort here and the server's page replaces them quietly
      // (no "Loading…", no reload look).
      setRows((prev) => moveRowInList(sortByPosition(prev), rowId, afterId, beforeId));
      quietRefreshRef.current = true;
      setSort({ ...MANUAL_ORDER_SORT });
      toast.info('Sorted by manual order');
    }
    keepCursorOn(rowId);
  }, [api, rows, treeRows, isManualOrder, isColumnsSetup, tableId, putCursorOnRow, placeTopLevelRow]);

  /** "Move into" for drag-into (the hook is set up before moveRowsInto is defined below). */
  const moveRowsIntoRef = useRef<(rowIds: string[], newParentId: string | null, allRows: DataRow[]) => boolean>(() => false);
  const rowDrag = useRowReorderDrag(treeRows, moveRowTo, (rowId, parentId) => moveRowsIntoRef.current([rowId], parentId, rowsRef.current));

  const completion = useNodeCompletion({
    api: isColumnsSetup ? null : api, tableId, rows, setRows, customColumns, setCustomColumns, onWriteError: handleCellWriteError, undoHistory,
  });

  const toggleDone = (rowIds: string[]) => { if (access.allow('edit', rowIds)) completion.toggleDone(rowIds); };
  const toggleTimer = (rowId: string) => { if (access.allow('edit', [rowId])) timeTracking.toggle(rowId); };

  /** The row and, when it is part of the selection, every selected row (menus act on the whole selection). */
  const rowWithSelection = (rowId: string): string[] => {
    const selected = selectedTreeRowIds();
    return selected.includes(rowId) ? selected : [rowId];
  };

  const timeTracking = useTimeTracking(api, tableId, (nodeId) => {
    const row = rows.find((candidate) => String(candidate['id'] ?? '') === nodeId);
    return row ? rowTitle(row) : nodeId;
  });

  /** Move a row one step up/down among its siblings (the occurrence under the cursor when the row shows twice). */
  const moveRowBy = useCallback((rowId: string, delta: MoveDelta) => {
    const cursorRow = cursorPos ? treeRows[cursorPos.row] : undefined;
    const treeRow = cursorRow?.rowId === rowId ? cursorRow : treeRows.find((candidate) => candidate.rowId === rowId);
    if (!treeRow) return;
    const index = siblingTreeRows(treeRows, treeRow).indexOf(treeRow);
    moveRowTo(treeRow.pathKey, index + delta);
  }, [cursorPos, moveRowTo, treeRows]);

  /** What the Share dialog shares, in words: '"Plan"' or '3 nodes'. */
  const shareSubject = (rowIds: string[]): string => {
    if (rowIds.length !== 1) return `${rowIds.length} nodes`;
    const row = rows.find((candidate) => String(candidate['id'] ?? '') === rowIds[0]);
    return row ? `“${rowTitle(row)}”` : 'this node';
  };

  /** Every row of the table as this device has it (services/rowTree.ts: this tab, else IndexedDB, else the server). */
  const wholeTableRows = useCallback((purpose: string): Promise<DataRow[]> => (
    api ? wholeTableRowsOf(api, tableId, () => rowsRef.current, purpose) : Promise.resolve(rowsRef.current)
  ), [api, tableId]);

  /**
   * What Export writes: every node of the table (or under the zoomed node), collapsed ones too, without the rows
   * and columns hidden here; values as they are copied to a spreadsheet.
   */
  const prepareExport = useCallback(async (onlyZoomed: boolean): Promise<ExportInput> => {
    const allRows = (await wholeTableRows('export')).filter((row) => !hiddenRowIds.has(String(row['id'] ?? '')));
    const byId = new Map(allRows.map((row) => [String(row['id'] ?? ''), row]));
    // A linked node may live in another table: name it from the rows those tables answered with, as the chips do.
    for (const linked of [...referenceRows.values(), classDataRows]) {
      for (const row of linked) if (!byId.has(String(row['id'] ?? ''))) byId.set(String(row['id'] ?? ''), row);
    }
    const nameOf = (id: string) => { const row = byId.get(id); return row ? rowTitle(row) : undefined; };
    const columnById = new Map(visibleLeafColumns.map((col) => [col.id, col]));
    const nameColumn = allLeafColumns.find((col) => col.id === FULL_NAME_COL_ID);
    return {
      rows: allRows,
      rootId: onlyZoomed ? zoomRowId ?? null : null,
      columns: visibleLeafColumns.filter((col) => col.id !== FULL_NAME_COL_ID).map((col) => ({ id: col.id, label: col.label })),
      nameLabel: nameColumn?.label ?? 'Full Name',
      nameOf: (row) => cellCopyText(rowVal(row, FULL_NAME_COL_ID), nameOf),
      cellText: (row, columnId) => {
        const col = columnById.get(columnId);
        return cellCopyText(rowVal(row, columnId, col?.sourcePath), nameOf, col);
      },
      richText: (row, columnId) => {
        const value = rowVal(row, columnId ?? FULL_NAME_COL_ID, columnId === null ? undefined : columnById.get(columnId)?.sourcePath);
        return typeof value === 'string' ? value : undefined;
      },
      notesOf: (row) => (cellRemarks[`${String(row['id'] ?? '')}:${NODE_REMARK_COLUMN_ID}`] ?? [])
        .map((remark) => (remark.kind === 'note' ? remark.body : `Comment: ${remark.body}`)),
      isDone,
    };
  }, [wholeTableRows, hiddenRowIds, visibleLeafColumns, allLeafColumns, zoomRowId, cellRemarks, referenceRows, classDataRows]);

  /** "Move into…": pick a new parent (searchable, whole table) for one or several nodes. */
  const openMoveRows = useCallback((rowIds: string[], anchor: { top: number; left: number }, purpose: 'move' | 'add-child' = 'move') => {
    if (!api || rowIds.length === 0 || !access.allow('edit', rowIds)) return;
    // Targets may be on other pages: the whole table (at once when this tab holds it).
    const now = wholeTableRowsNow(api, tableId, rowsRef.current);
    setMoveRowState({ purpose, rowIds, anchor, allRows: now ?? null });
    if (now) return;
    wholeTableRows('move into').then((allRows) => {
      setMoveRowState((prev) => (prev?.rowIds === rowIds ? { ...prev, allRows } : prev));
    });
  }, [api, access, tableId, wholeTableRows]);

  /**
   * Make each of `rowIds` (in order) a child of `newParentId` (null = top level) and of nothing else.
   * Returns whether they are there now (false when the move is refused).
   */
  const moveRowsInto = useCallback((rowIds: string[], newParentId: string | null, allRows: DataRow[]): boolean => {
    if (!api || isColumnsSetup || !access.allow('edit', newParentId ? [...rowIds, newParentId] : rowIds)) return false;
    const idOf = (row: DataRow) => String(row['id'] ?? '');
    if (newParentId) {
      const arriving = arrivingUnder(allRows.find((row) => idOf(row) === newParentId), allRows.filter((row) => rowIds.includes(idOf(row))));
      if (!allowUnder([newParentId], arriving, allRows)) return false;
    }
    let working = allRows;
    const allChanges = new Map<string, string[]>();
    const moves: { rowId: string; changes: Map<string, string[]>; before: DataRow[] }[] = [];
    for (const rowId of rowIds) {
      let changes: Map<string, string[]>;
      try {
        changes = planMove(working, rowId, newParentId);
      } catch (err) {
        toast.warning(err instanceof Error ? err.message : String(err));
        return false;
      }
      if (changes.size === 0) continue;
      moves.push({ rowId, changes, before: working });
      changes.forEach((childIds, parentId) => allChanges.set(parentId, childIds));
      working = working.map((row) => (changes.has(idOf(row)) ? { ...row, [PARENT_CHILD_FIELD_ID]: changes.get(idOf(row)) } : row));
    }
    if (moves.length === 0) return true;
    const titleOf = (id: string) => {
      const row = allRows.find((candidate) => idOf(candidate) === id);
      return row ? `"${rowTitle(row)}"` : id;
    };
    const what = moves.length === 1 ? titleOf(moves[0].rowId) : `${moves.length} nodes`;
    const label = `Move ${what} into ${newParentId ? titleOf(newParentId) : 'the top level'}`;
    undoHistory.group(label, () => {
      for (const move of moves) pushMoveUndo(label, move.rowId, childListsIn(move.before, move.changes.keys()), move.changes);
    });
    // Moved in from outside this view (cut elsewhere, pasted in a zoomed node): the nodes and everything under them.
    const arriving = new Set(moves.flatMap((move) => [move.rowId, ...descendantIds(working, move.rowId)]));
    setRows((prev) => {
      const shown = new Set(prev.map(idOf));
      const moved = prev.map((row) => (allChanges.has(idOf(row)) ? { ...row, [PARENT_CHILD_FIELD_ID]: allChanges.get(idOf(row)) } : row));
      const parentShown = newParentId === null || shown.has(newParentId);
      return parentShown ? [...moved, ...working.filter((row) => arriving.has(idOf(row)) && !shown.has(idOf(row)))] : moved;
    });
    if (newParentId) setCollapsedRowIds((prev) => { const next = new Set(prev); next.delete(newParentId); return next; });
    // One move after another, each against the lists as they were just before it (keeps the order).
    moves.reduce(
      (previous, move) => previous.then(() => applyMove(api, tableId, move.rowId, move.changes, move.before)),
      Promise.resolve(),
    ).catch((err: unknown) => showProblem('Could not move', err));
    putCursorOnRow(moves[0].rowId, newParentId ?? undefined, moves.map((move) => move.rowId));
    return true;
  }, [api, tableId, putCursorOnRow, undoHistory, pushMoveUndo, allowUnder]);
  moveRowsIntoRef.current = moveRowsInto;

  /** Put the existing node `childId` under `parentId` as its last child too (one queued item; it stays where it was). */
  const addExistingChild = useCallback((parentId: string, childId: string, allRows: DataRow[]) => {
    if (!api || isColumnsSetup || !access.allow('edit', [parentId, childId])) return;
    const idOf = (row: DataRow) => String(row['id'] ?? '');
    const parent = rowsRef.current.find((row) => idOf(row) === parentId) ?? allRows.find((row) => idOf(row) === parentId);
    const child = allRows.find((row) => idOf(row) === childId);
    if (!parent || !child) return;
    const children = childIdsOf(parent);
    if (children.includes(childId) || !allowUnder([parentId], [child], allRows)) return;
    setRows((prev) => {
      const next = prev.map((row) => (idOf(row) === parentId ? { ...row, [PARENT_CHILD_FIELD_ID]: [...childIdsOf(row), childId] } : row));
      return prev.some((row) => idOf(row) === childId) ? next : [...next, child];
    });
    api.placeRelationItem(tableId, parentId, PARENT_CHILD_FIELD_ID, childId, children[children.length - 1] ?? '', '')
      .catch((error: unknown) => logger.error({ error: String(error), parentId, childId }, 'add existing child: could not queue it'));
    setCollapsedRowIds((prev) => { const next = new Set(prev); next.delete(parentId); return next; });
    pushMoveUndo(`Add "${rowTitle(child)}" under "${rowTitle(parent)}"`, childId, new Map([[parentId, children]]), new Map([[parentId, [...children, childId]]]));
    putCursorOnRow(childId, parentId);
  }, [api, access, tableId, putCursorOnRow, pushMoveUndo, allowUnder]);

  /** Set below, where remarks are saved. */
  const putRemarkRef = useRef<(id: string, kind: 'note' | 'comment', body: string, targets: RemarkTarget[]) => void>(() => {});
  // ── App clipboard: copy or cut nodes, paste them inside another node ──────
  const lackingRequired = useMemo(() => requiredCheck(allLeafColumns, hasAttribute), [allLeafColumns, hasAttribute]);
  const whyNotCopiedHere = useCallback((nodes: DataRow[]) => whyNotCopied(nodes, lackingRequired, rowTitle), [lackingRequired]);
  const { cutRowIds, pasteLabel, copyNodes, duplicateNodes, pasteInsideChecked, importNodes, nodesAsMade } = useNodeClipboard({
    api, access, tableId, rows, rowsRef, treeRowsRef, allLeafColumns, setRows, setTotal, setCollapsedRowIds, placeTopLevelRow,
    moveRowsInto, wholeTableRows, putCursorOnRow, pushCreatedUndo, putRemarkRef, rowClassBadges,
    whyNotCopied: whyNotCopiedHere, classRules,
  });

  /**
   * Ctrl+V in the table: nodes on the system clipboard (copied in any tab, window or browser of the app) are
   * pasted inside the node under the cursor; without them, this device's app clipboard, unless the system
   * clipboard holds other text (copied elsewhere since): that is pasted as an outline, one node per line,
   * nested by indentation (a list from Workflowy, Markdown, an email…).
   * The paste is caught by a hidden editable element: browsers hand only plain text to a non-editable one.
   */
  const pasteCatcherRef = useRef<HTMLDivElement>(null);
  /** Ctrl+V of images on a cell: a file column gets them as files, a text cell shows them after its text. */
  const pasteImagesIntoCell = (keepImages: () => FileRef[]) => {
    const rowIndex = cursorPos?.row ?? -1;
    const treeRow = treeRows[rowIndex];
    const columnId = cursorPos ? allColumnsForSelection[cursorPos.col]?.id : undefined;
    const column = allLeafColumns.find((candidate) => candidate.id === columnId);
    const kind = column ? imagePasteKind(column) : null;
    if (!treeRow || !column || !kind || !isCellEditable(column.id, treeRow.rowId)) {
      toast.info('To paste an image, select a text or file cell first.');
      return;
    }
    const current = rowVal(treeRow.row, column.id, column.sourcePath);
    const refs = keepImages();
    if (refs.length === 0) return;
    if (kind === 'file') {
      saveCellValue(rowIndex, treeRow.rowId, column.id, [...fileRefsOf(current), ...refs]);
      return;
    }
    saveCellValue(rowIndex, treeRow.rowId, column.id, withEmbedded(current, refs.map((ref) => imageLink(ref.name, ref.id))));
  };
  /** A text cell's value with pictures or drawings after its text, each on its own line. */
  const withEmbedded = (current: unknown, links: string[]): string => {
    const text = current == null ? '' : String(current);
    // A line break in formatted (HTML) text is <br>, a newline would vanish.
    const lineBreak = hasFormatting(text) ? '<br>' : '\n';
    const embedded = links.join(lineBreak);
    return text.trim() ? `${text}${lineBreak}${embedded}` : embedded;
  };
  /**
   * The cell menu's drawings (DrawingCell): a new one after a text cell's text, opened at once to draw on; and each
   * drawing already in the cell, opened (with the keyboard or a finger, not only by clicking its picture).
   */
  /** The cell menu's "Note on the value" (Alt+N). */
  const valueNoteActions = (rowId: string, columnId: string) => {
    const rowIndex = treeRows.findIndex((treeRow) => treeRow.rowId === rowId);
    const column = allLeafColumns.find((candidate) => candidate.id === columnId);
    if (rowIndex < 0 || !takesValueNotes(column)) return [];
    const { row } = treeRows[rowIndex];
    return [{
      id: 'value-note',
      icon: NotebookPen,
      label: `${valueNoteOf(row, column.id) ? 'Edit the' : 'Add a'} note on the value (${commandHint('valueNote')})`,
      run: () => openValueNoteEditor(rowIndex, rowId, row, column),
    }];
  };

  const drawingActions = (rowId: string, columnId: string) => {
    const rowIndex = treeRows.findIndex((treeRow) => treeRow.rowId === rowId);
    const treeRow = treeRows[rowIndex];
    const column = allLeafColumns.find((candidate) => candidate.id === columnId);
    if (!treeRow || !column || imagePasteKind(column) !== 'text') return [];
    const current = rowVal(treeRow.row, column.id, column.sourcePath);
    const opens = [...String(current ?? '').matchAll(boardLinkPattern())].map(([, name, boardId]) => ({
      id: `open-drawing-${boardId}`,
      icon: PenLine,
      label: `Draw on “${name || NEW_DRAWING_NAME}”`,
      run: () => openBoardInDialog(boardId),
    }));
    if (!isCellEditable(column.id, rowId)) return opens;
    return [...opens, {
      id: 'insert-drawing',
      icon: PenLine,
      label: 'Insert a drawing',
      run: () => {
        void newDrawing()
          .then((boardId) => {
            saveCellValue(rowIndex, rowId, column.id, withEmbedded(current, [boardLink(NEW_DRAWING_NAME, boardId)]));
            openBoardInDialog(boardId);
          })
          .catch((error: unknown) => showProblem('Could not make a drawing', error));
      },
    }];
  };
  const pasteFromClipboard = (event: React.ClipboardEvent) => {
    event.preventDefault();
    wrapperRef.current?.focus({ preventScroll: true });
    // No node under the cursor (an empty zoomed node, the + Add row line): inside the zoomed node.
    const cursorRowId = (cursorPos ? treeRows[cursorPos.row]?.rowId : undefined) ?? zoomRowId ?? undefined;
    if (!cursorRowId) return;
    const data = event.clipboardData;
    const images = clipboardImages(data);
    if (images.length > 0) {
      pasteImagesIntoCell(() => images.map(addFileNow));
      return;
    }
    const fromSystem = clipboardFromHtml(data.getData('text/html'));
    // Pictures copied from a web page (no nodes of this app): into the cell, as image files.
    const imageSources = fromSystem ? [] : clipboardImageSources(data);
    if (imageSources.length > 0) {
      pasteImagesIntoCell(() => imageSources.map(({ source, name }) => addImageFromSource(source, name)).filter((ref): ref is FileRef => ref !== null));
      return;
    }
    const local = appClipboard$.value;
    const text = data.getData('text/plain');
    // Into value cells: the values (from a spreadsheet, or copied here), as a spreadsheet pastes them.
    const block = selectedCellBlock();
    if (!fromSystem && block && actsOnValues(block)) {
      pasteValues(text, block, copiedCellsFromHtml(data.getData('text/html')));
      return;
    }
    const localStillCopied = local && (!text || sameClipboardText(text, clipboardTitles(local, rowTitle).join('\n')));
    const clipboard = fromSystem ?? (localStillCopied ? local : null);
    const outline = clipboard ? null : outlineClipboard(text, tableId);
    if (clipboard) pasteInsideChecked(cursorRowId, clipboard);
    else if (outline) pasteInsideChecked(cursorRowId, outline);
    else toast.info('Nothing to paste: copy nodes (Ctrl+C) or a list of lines first.');
  };

  /**
   * Typing a name, outliner style (Settings): ↑ / ↓ on the first / last line carry on in the name above / below,
   * Backspace in an empty name (nothing under the node) removes the node and carries on in the name above.
   */
  const outlinerNameKey = (e: React.KeyboardEvent<HTMLDivElement>): boolean => {
    if (!editingCell || editingCell.colId !== FULL_NAME_COL_ID || settings$.value.nameEditing !== 'outliner') return false;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
    const editor = e.currentTarget;
    const { rowIndex, rowId } = editingCell;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const up = e.key === 'ArrowUp';
      const target = rowIndex + (up ? -1 : 1);
      if (target < 0 || target >= treeRows.length || !caretOnEdgeLine(editor, up ? 'first' : 'last')) return false;
      e.preventDefault();
      if (commitEdit()) outliner.editNameAt(target);
      return true;
    }
    if (e.key === 'Backspace' && (editor.textContent ?? '') === '') {
      const treeRow = treeRows[rowIndex];
      if (!treeRow || childIdsOf(treeRow.row).length > 0 || isLockedRow(rowId)) return false;
      e.preventDefault();
      cancelEdit();
      removeEmptyNode(rowId);
      if (rowIndex > 0) outliner.editNameAt(rowIndex - 1);
      return true;
    }
    return false;
  };

  // ── Value cells like a spreadsheet's (Settings: "Cells outside the name column") ──
  const {
    selectedCellBlock, actsOnValues, nameOfNode, copyValues, clearValues, insertNow, fillDown, fillRight, fillHandleStart, fillHandleOver, fillCornerKey, fillHandleEnd, pasteValues,
  } = useValueCells({
    tableId, treeRows, rowsRef, linkedRowsByTable: referenceRows, selectableColumns, selectedKeys, cursorPos, cellKey, rowIndexOfKey, selectBlock,
    isCellEditable, persistCellValue, undoHistory, isEditing: editingCell !== null, valueCells: appSettings.valueCells,
  });

  const findReplace = useFindReplace({
    treeRows,
    columns: selectableColumns,
    cursor: cursorPos,
    selectedBlock: selectedCellBlock,
    isCellEditable,
    persistCellValue,
    groupUndo: undoHistory.group,
    nameOfNode,
    selectCell: selectSearchCell,
  });

  /**
   * What the bottom bar says about the selection (which stats: a setting). Two or more nodes (their names
   * selected): how many, and each column's totals over them. Cells: their count, the totals of their numbers (with
   * units, and three-point estimates), as in Sheets, and the words and characters of their text, as Docs' word
   * count (also for a single cell).
   */
  const selectionSummary = useMemo((): SelectionSummary | null => {
    const block = selectedCellBlock();
    if (!block) return null;
    const shown = appSettings.selectionStats;
    if (block.rowIndexes.length > 1 && block.columns.some((col) => col.id === FULL_NAME_COL_ID)) {
      const nodes = block.rowIndexes.map((rowIndex) => treeRows[rowIndex]);
      const columnLines = visibleLeafColumns
        .filter((col) => !NOT_TOTALLED_COLUMNS.has(col.id))
        .map((col) => {
          const texts = numberStatsTexts(selectionStats(nodes.map(({ row }) => cellRuleValue(row, col, compiledExprs)), numberFormatter(numberFormats.get(col.id))), shown);
          return texts.length > 0 ? `${col.label}: ${texts.join(' · ')}` : null;
        })
        .filter((line): line is string => line !== null);
      const lines = [...(shown.includes('count') ? [`${nodes.length.toLocaleString()} / ${treeRows.length.toLocaleString()} nodes selected`] : []), ...columnLines];
      return lines.length > 0 || shown.length < STAT_KINDS.length ? { text: lines.join(' · '), lines } : null;
    }
    const values = block.rowIndexes.flatMap((rowIndex) => block.columns.map((col) => cellRuleValue(treeRows[rowIndex].row, col, compiledExprs)));
    // Cells of columns sharing one number format: their totals in it too.
    const formats = new Set(block.columns.map((col) => numberFormatText(numberFormats.get(col.id) ?? null)));
    const sharedFormat = formats.size === 1 ? numberFormats.get(block.columns[0].id) : undefined;
    const text = selectionStatsText(selectionStats(values, numberFormatter(sharedFormat)), shown, values.length === 1);
    return text ? { text, lines: text.split(' · ') } : null;
  }, [selectedKeys, cursorPos, treeRows, selectableColumns, visibleLeafColumns, compiledExprs, appSettings.selectionStats, numberFormats]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Top bar pins: nodes one click away from any table ─────────────────────
  const toolbarPins = useBehaviorSubject(toolbarPins$, []);
  const pinLabel = (rowId: string) => (isPinned(toolbarPins, tableId, rowId) ? 'Unpin from top bar' : 'Pin to top bar');
  const pinLook = (row: DataRow): PinLook => ({ title: rowTitle(row), classIds: rowClassIds(row), badges: rowClassBadges(row) });
  const togglePinned = (rowId: string) => {
    const row = rowsRef.current.find((candidate) => String(candidate['id'] ?? '') === rowId);
    togglePin({ tableId, rowId, ...(row ? pinLook(row) : { title: '' }) });
  };
  // Pinned nodes of this table show their current names and class icons.
  useEffect(() => {
    const byId = new Map(rows.map((row) => [String(row['id'] ?? ''), row]));
    refreshPins(tableId, (rowId) => { const row = byId.get(rowId); return row ? pinLook(row) : undefined; });
  }, [rows, tableId, toolbarPins, classBadgeById]); // eslint-disable-line react-hooks/exhaustive-deps

  // This table's class (table id = class id) decides which object actions its rows offer.
  const objectActions = useMemo(
    () => actionsForClass(classDataRows.find((classRow) => String(classRow['id'] ?? '') === tableId)),
    [classDataRows, tableId],
  );

  const runObjectAction = useCallback((action: ObjectAction, rowId: string) => {
    const row = rows.find((candidate) => String(candidate['id'] ?? '') === rowId);
    if (!row) return;
    const title = rowTitle(row);
    toast.promise(
      action.run({ row, rowTitle: title, setCell: (columnId, value) => persistCellValue(rowId, columnId, value) }),
      {
        loading: `${action.runningLabel} "${title}"`,
        success: (message) => message,
        error: (err: unknown) => ({ message: `${action.label} failed`, description: problemOf(err).reason }),
      },
    );
  }, [persistCellValue, rows]);

  /** A board node opens as the whiteboard it is (its items are its children here). */
  const boardActions = (rowId: string) => (rowClassIds(rows.find((row) => String(row['id'] ?? '') === rowId)).includes(BOARD_CLASS_ID)
    ? [{ id: 'open-board', label: 'Open as whiteboard', run: () => goTo(boardHref(rowId)) }]
    : []);

  const openRowAsTable = useCallback((rowId: string) => {
    if (!onOpenRowAsTable) return;
    const row = rows.find((candidate) => String(candidate['id'] ?? '') === rowId);
    onOpenRowAsTable(rowId, row ? rowTitle(row) : rowId);
  }, [onOpenRowAsTable, rows]);

  const handleResizerPointerDown = (event: React.PointerEvent<HTMLDivElement>, columnId: string) => {
    event.preventDefault();
    event.stopPropagation();
    resizingRef.current = { id: columnId, startX: event.clientX, startWidth: columnWidths[columnId] ?? 120 };
    const onMove = (e: PointerEvent) => {
      if (!resizingRef.current) return;
      const { id, startX, startWidth } = resizingRef.current;
      setColumnWidths((prev) => ({ ...prev, [id]: Math.max(startWidth + e.clientX - startX, 8) }));
    };
    const onUp = () => {
      resizingRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  // Close column menu on outside click
  useEffect(() => {
    if (!openMenuColumn) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest('.context-menu') && !t.closest('.column-action-button')) {
        closeColumnMenu();
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [openMenuColumn]);

  // Close cell menu on outside click
  useEffect(() => {
    if (!cellMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.context-menu')) closeCellMenu();
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [cellMenu]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!rowMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.row-object-menu')) setRowMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setRowMenu(null);
      wrapperRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [rowMenu]);

  // All stable column ids currently visible, used for duplicate-ID validation.
  const existingColNames = useMemo<Set<string>>(() => new Set([
    ...allLeafColumns.map((c) => c.id),
    ...customColumns.map((cc) => cc.id),
  ]), [allLeafColumns, customColumns]);

  // Tables a new reference column can point to; refreshed each time the add-column dialog opens.
  useEffect(() => {
    if (addColAfter === null || !api) return;
    api.fetchTables()
      .then(setReferenceTargetTables)
      .catch((err: unknown) => logger.error({ err }, 'add column: failed to load tables for reference picker'));
  }, [addColAfter, api]);

  /** A new column made required: its setting queued right after the column itself. */
  const queueRequired = useCallback((columnId: string, required: boolean | undefined) => (
    required ? api?.setColumnSetting(columnId, 'required', true, tableId) : undefined
  ), [api, tableId]);

  const handleDialogConfirm = useCallback((afterColId: string, payload: AddColumnPayload) => {
    if (!api) return;
    setAddColAfter(null);
    closeColumnMenu();
    const id = payload.customId ?? newId();
    const positionAfter = afterColId || null;
    const col = newColumnFromPayload(id, positionAfter, payload);
    const grouped = new Set(payload.groupColumnIds);
    setCustomColumns((prev) => [
      ...prev.map((candidate) => (grouped.has(candidate.id)
        ? { ...candidate, parent_ids: [id], tree_parent_id: id }
        : candidate)),
      col,
    ]);
    insertColumnAfter(id, positionAfter);
    pendingFocusColRef.current = id;
    const columnsBefore = customColumns;
    api.createCustomColumn(payload.ownerId, { ...columnCreateBody(col), view_id: tableId }, id)
      .then(() => queueRequired(id, payload.required))
      .then(() => moveColumnsIntoNewGroup(tableId, columnsBefore, id, payload.groupColumnIds))
      .catch((err: unknown) => {
        logger.error({ err, columnId: id }, 'create column failed');
        showProblem(`Could not create column "${col.title ?? id}"`, err);
        setCustomColumns((prev) => prev
          .filter((candidate) => candidate.id !== id)
          .map((candidate) => (grouped.has(candidate.id)
            ? columnsBefore.find((old) => old.id === candidate.id) ?? candidate
            : candidate)));
      });
  }, [api, customColumns, tableId, insertColumnAfter, queueRequired]);

  /** Columns setup: the new column goes into the table being set up (after its last column); the list reloads. */
  /**
   * Group columns a new column can go under, named as shown. Only real group columns (Add column → Group): a
   * group kept only on this device, or a matrix's node, holds no columns.
   */
  const newColumnGroupChoices = (): GroupChoice[] => (isColumnsSetup
    ? setupAllRowsRef.current
      .filter((row) => row[TYPE_COL_ID] === 'group' && targetCustomColIdsRef.current.has(String(row['id'] ?? '')))
      .map((row) => ({ id: String(row['id'] ?? ''), label: String(row[FULL_NAME_COL_ID] || row['id'] || '') }))
    : groupChoicesOf(columns).filter((choice) => customColByColumnId.has(choice.id)));

  const addTargetColumn = (afterColId: string, payload: AddColumnPayload) => {
    if (!api || !columnsSetupForTableId) return;
    setAddColAfter(null);
    const id = payload.customId ?? newId();
    const col = newColumnFromPayload(id, afterColId || null, payload);
    const targetColumns = targetCustomColsRef.current;
    const setup = setupDataRef.current;
    if (setup) {
      // Shown at once, grouped columns already inside the new group (no re-read: the server may still be writing).
      const shown = payload.groupColumnIds.reduce((columns, childId) => withColumnMoved(columns, childId, id, id), [...setup.customColumns, col]);
      showViewRows(setupView(setupDataWithColumns(columnsSetupForTableId, setup, shown)));
    }
    api.createCustomColumn(payload.ownerId, { ...columnCreateBody(col), view_id: columnsSetupForTableId }, id)
      .then(() => queueRequired(id, payload.required))
      .then(() => moveColumnsIntoNewGroup(columnsSetupForTableId, targetColumns, id, payload.groupColumnIds))
      .catch((err: unknown) => {
        logger.error({ err, columnId: id, tableId: columnsSetupForTableId }, 'columns setup: create column failed');
        showProblem(`Could not create column "${col.title ?? id}"`, err);
        setRetryKey((key) => key + 1);
      });
  };
  /** Where a new column can belong: the view's root/sub-item class hierarchies, then the view alone if not a class view. */
  const columnOwnerChoices = useMemo<ColumnOwnerChoice[]>(() => {
    const viewId = columnsSetupForTableId ?? tableId;
    const seedIds = [...new Set([...columnOwnerClasses.map((owner) => owner.id), ...viewClassIds, ...childClassIds])];
    const hierarchyIds = classesInHierarchies(seedIds, classDataRows);
    const labelById = new Map([
      ...columnOwnerClasses.map((owner) => [owner.id, owner.label] as const),
      ...rowClasses.map((cls) => [cls.id, cls.name] as const),
      ...classDataRows.map((row) => [String(row['id'] ?? ''), String(row[FULL_NAME_COL_ID] || row['id'] || '')] as const),
    ]);
    // Named as classes ("Product"), not as their views ("Product Items").
    const classChoices = treePickerItems
      .filter((item) => hierarchyIds.has(item.id))
      .map((item) => ({ id: item.id, label: item.label, isClass: true }));
    const included = new Set(classChoices.map((choice) => choice.id));
    for (const id of seedIds) {
      if (included.has(id)) continue;
      classChoices.push({ id, label: labelById.get(id) ?? id, isClass: true });
      included.add(id);
    }
    const viewOnly = classChoices.some((owner) => owner.id === viewId) ? [] : [{ id: viewId, label: 'Only this view', isClass: false }];
    return [...classChoices, ...viewOnly];
  }, [childClassIds, classDataRows, columnOwnerClasses, columnsSetupForTableId, rowClasses, tableId, treePickerItems, viewClassIds]);

  /** Where columns made without the Add column dialog belong (an import's, the AI fill's): its first choice (the class, else the view). */
  const newColumnOwnerId = (columnOwnerChoices.find((choice) => choice.isClass) ?? columnOwnerChoices[0])?.id ?? tableId;
  const fileImport = useImportFile({
    api, tableId, allLeafColumns, zoomRowId, setCustomColumns, insertColumnAfter, importNodes, ownerId: newColumnOwnerId,
    nodesAsMade, lackingRequired, readCell: readCellText,
  });
  const makeColumn = useMakeColumn({ api, tableId, setCustomColumns, insertColumnAfter, ownerId: newColumnOwnerId });
  const aiFill = useAiFill({
    tableId, tableName: viewTitle || 'the table', treeRows, selectedKeys, columns: visibleLeafColumns,
    descriptionOf: (columnId) => customColByColumnId.get(columnId)?.description ?? undefined,
    rowsRef, nameOfNode, ancestorsOf: (rowId) => ancestorPathOf.get(rowId) ?? [], zoomedNode, makeColumn, importNodes, persistCellValue,
    nodesAsMade, lackingRequired,
    groupUndo: undoHistory.group,
  });
  /** Columns a file column can go into, the name first. */
  const importColumnChoices = useMemo(() => {
    const choices = importTargetColumns(allLeafColumns).map((column) => ({ id: column.id, label: column.label }));
    return [...choices.filter((choice) => choice.id === FULL_NAME_COL_ID), ...choices.filter((choice) => choice.id !== FULL_NAME_COL_ID)];
  }, [allLeafColumns]);

  /** A column header dropped on the middle of another: both go into a new group column (saved for everyone), as Add column → Group would. */
  const groupTwoColumns = (fromId: string, toId: string) => {
    const stored = (id: string) => customColumns.find((candidate) => candidate.id === id);
    const builtIn = [fromId, toId].find((id) => !stored(id));
    const refusal = builtIn
      ? `${columnNames([builtIn])} is built in, so it cannot go into a group.`
      : intoGroupRefusal(customColumns, fromId, toId);
    if (refusal) {
      toast.info(refusal, { id: 'column-into-group' });
      return;
    }
    handleDialogConfirm(toId, {
      title: `${columnTitleOf(fromId)} / ${columnTitleOf(toId)}`,
      columnType: 'group',
      customId: null,
      description: null,
      expression: null,
      refTableId: null,
      refClassIds: [],
      matrixValueType: 'text',
      groupColumnIds: [toId, fromId],
      // The new group takes the place of the column dropped on, inside the same group.
      parentGroupId: stored(toId)?.parent_ids?.at(-1) ?? null,
      ratingMax: DEFAULT_RATING_MAX,
      ownerId: columnOwnerChoices[0]?.id ?? tableId,
    });
  };

  const targetColumnChoices = useMemo<FormulaFieldChoice[]>(
    () => (isColumnsSetup
      ? setupAllRowsRef.current.map((row) => ({ id: String(row['id'] ?? ''), label: String(row[FULL_NAME_COL_ID] ?? row['id'] ?? '') }))
      : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isColumnsSetup, rows],
  );

  const toggleColumnFrozenRef = useRef<(colId: string, isFrozen: boolean) => void>(() => {});
  const toggleColumnFrozen = useCallback((colId: string, isFrozen: boolean) => {
    const col = allLeafColumns.find((c) => c.id === colId);
    const customId = col?.customColumnId ?? customColByColumnId.get(colId)?.id;
    if (!customId || !api) return;
    undoHistory.push({
      label: `${isFrozen ? 'Freeze' : 'Unfreeze'} column "${col?.label ?? colId}"`,
      undo: () => toggleColumnFrozenRef.current(colId, !isFrozen),
      redo: () => toggleColumnFrozenRef.current(colId, isFrozen),
    });
    setCustomColumns((prev) => withFrozenColumn(prev, customId, isFrozen));
    api.setColumnFrozen(tableId, customId, isFrozen)
      .catch((err: unknown) => showProblem('Could not update column', err));
  }, [allLeafColumns, customColByColumnId, tableId, api, undoHistory]);
  toggleColumnFrozenRef.current = toggleColumnFrozen;

  const setColumnFormulaRef = useRef<(columnId: string, formula: string) => void>(() => {});
  /** A calculated column's new formula: on screen at once, then queued as the column's Formula cell (works offline). */
  const setColumnFormula = useCallback((columnId: string, formula: string) => {
    const cc = customColumns.find((candidate) => candidate.id === columnId);
    const before = cc?.expression?.trim() ?? '';
    if (!cc || !api || before === formula) return;
    const label = `Change the formula of "${columnLabel(cc)}"`;
    undoHistory.push({
      label,
      undo: () => setColumnFormulaRef.current(columnId, before),
      redo: () => setColumnFormulaRef.current(columnId, formula),
    });
    setCustomColumns((prev) => prev.map((candidate) => candidate.id === columnId ? { ...candidate, expression: formula } : candidate));
    api.setColumnSetting(columnId, 'expression', formula, tableId).catch((err: unknown) => {
      logger.error({ err, columnId, formula }, 'queueing the column formula failed');
      showProblem('Could not save the formula', err);
    });
  }, [api, customColumns, undoHistory]);
  setColumnFormulaRef.current = setColumnFormula;

  /** The column becomes an attribute of exactly these classes (its places in other tables' trees stay). */
  const setAttributeClasses = (column: ApiCustomColumn, classIds: string[]) => {
    const before = (column.owner_ids ?? []).filter((id) => classBadgeById.has(id));
    const names = (classId: string) => ({ column: column.title?.trim() || 'this column', className: classBadgeById.get(classId)?.name ?? 'a class' });
    for (const classId of classIds.filter((id) => !before.includes(id))) itemAttributes.setAttributeOf(column.id, classId, true, names(classId));
    for (const classId of before.filter((id) => !classIds.includes(id))) itemAttributes.setAttributeOf(column.id, classId, false, names(classId));
  };

  const saveColumnProperties = useCallback((columnId: string, payload: ColumnPropertiesPayload) => {
    if (!api) return;
    const setup = columnsSetupForTableId ? setupDataRef.current : null;
    const current = (setup?.customColumns ?? customColumns).find((cc) => cc.id === columnId);
    if (payload.ownerClassIds && current) setAttributeClasses(current, payload.ownerClassIds);
    // Each changed setting is one cell of the column node, queued (works offline; the column stays in its group).
    const changes = columnPropertyChanges(current, payload);
    if (payload.expression !== undefined) {
      if (setup) changes.push(['expression', payload.expression]);
      else setColumnFormula(columnId, payload.expression);
    }
    if (changes.length === 0) return;
    const withChanges = (columns: ApiCustomColumn[]) => columns.map((cc) => (cc.id === columnId ? changes.reduce((column, [setting, value]) => withColumnSetting(column, setting, value), cc) : cc));
    if (setup && columnsSetupForTableId) showViewRows(setupView(setupDataWithColumns(columnsSetupForTableId, setup, withChanges(setup.customColumns))));
    else setCustomColumns(withChanges);
    for (const [setting, value] of changes) {
      api.setColumnSetting(columnId, setting, value, tableId).catch((err: unknown) => {
        logger.error({ err, columnId, setting }, 'queueing a column setting failed');
        showProblem('Could not update the column', err);
      });
    }
  }, [api, customColumns, columnsSetupForTableId, setColumnFormula, classBadgeById, itemAttributes]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The class chosen for the missing attribute gets it, and the cell the user wanted to edit opens. */
  const addAskedAttribute = (badge: ClassBadge) => {
    const { question } = itemAttributes;
    itemAttributes.closeQuestion();
    if (!question) return;
    itemAttributes.giveToClass(question.columnId, badge.id, { column: columnTitleOf(question.columnId), className: badge.name });
    const rowIndex = treeRows.findIndex((treeRow) => treeRow.rowId === question.rowId);
    const column = allLeafColumns.find((candidate) => candidate.id === question.columnId);
    const opensEditor = column && !isReferenceColumn(column) && !isBooleanColumn(column) && !isRatingColumn(column) && !isFileColumn(column);
    if (rowIndex >= 0 && opensEditor) openCellEditor(rowIndex, question.rowId, treeRows[rowIndex].row, column);
    else wrapperRef.current?.focus({ preventScroll: true });
  };

  const deleteCustomColumn = useCallback((colId: string) => {
    const colMeta = customColByColumnId.get(colId);
    if (!colMeta || isColumnReadOnly(colMeta)) return;
    // Count associated remarks and flags from local state, then show confirmation.
    const suffix = `:${colId}`;
    const noteIds    = new Set<string>();
    const commentIds = new Set<string>();
    for (const [key, remarks] of Object.entries(cellRemarks)) {
      if (key.endsWith(suffix) || key === colId) {
        for (const r of remarks) {
          if (r.kind === 'note')    noteIds.add(r.id);
          else if (r.kind === 'comment') commentIds.add(r.id);
        }
      }
    }
    let flagCount = 0;
    for (const key of Object.keys(cellFlags)) {
      if (key.endsWith(suffix) || key === `header:${colId}`) flagCount++;
    }
    const column = allLeafColumns.find((c) => c.id === colId);
    const label = column?.label ?? colId;
    closeColumnMenu();
    setPendingDeleteCol({ colId, label, notes: noteIds.size, comments: commentIds.size, flags: flagCount, values: null });
    // Values on every page, not only the loaded one (this device's copy when offline).
    const countValues = (tableRows: DataRow[]) => tableRows.filter((row) => hasValue(rowVal(row, colId, column?.sourcePath))).length;
    (api ? fetchAllRows(api, tableId) : Promise.resolve(rowsRef.current))
      .catch((err: unknown) => {
        logger.warn({ err, colId }, 'delete column: could not load the whole table; counting the loaded rows');
        return rowsRef.current;
      })
      .then((tableRows) => {
        const values = countValues(tableRows);
        setPendingDeleteCol((current) => (current?.colId === colId ? { ...current, values } : current));
      });
  }, [api, tableId, customColByColumnId, cellRemarks, cellFlags, allLeafColumns]);

  const confirmDeleteCustomColumn = useCallback(() => {
    if (!pendingDeleteCol || !api) return;
    const { colId } = pendingDeleteCol;
    const colMeta = customColByColumnId.get(colId);
    if (!colMeta || isColumnReadOnly(colMeta)) return;
    api.deleteCustomColumn(colMeta.id, tableId).catch((err: unknown) => logger.error({ err, colId }, 'delete column: could not queue it'));
    setHiddenColumns((prev) => prev.filter((c) => c !== colId));
    setPendingDeleteCol(null);
    setDeletingCols((prev) => new Set([...prev, colId]));
    setTimeout(() => {
      setCustomColumns((prev) => prev.filter((c) => c.id !== colMeta.id));
      setDeletingCols((prev) => { const next = new Set(prev); next.delete(colId); return next; });
    }, 380);
  }, [api, tableId, customColByColumnId, pendingDeleteCol]);

  const deletion = useNodeDeletion({
    api,
    tableId,
    rows,
    setRows,
    setTotal,
    isLockedRow: isColumnsSetup ? () => true : isLockedRow,
    removeLocalRow,
    forgetRemoved: (rowId) => { removedRowIdsRef.current.delete(rowId); countedRemovalsRef.current.delete(rowId); },
    undoHistory,
  });

  /**
   * Columns setup: indent / outdent / moves / drag and drop put a column into / out of a group column and among its
   * siblings, as for items (the column tree, saved for everyone); built-in columns only follow this device's
   * column order. Shown at once.
   */
  const applySetupTreeEdit = (edit: TreeEdit, description: string) => {
    const targetId = columnsSetupForTableId;
    const setup = setupDataRef.current;
    if (!api || !targetId || !setup) return;
    const labelOf = (id: string) => String(setup.rows.find((row) => String(row['id'] ?? '') === id)?.[FULL_NAME_COL_ID] ?? id);
    if (edit.rowId === ROW_NUM_COL_ID || edit.rowId === ADD_COL_VIRTUAL_ID) {
      toast.info(`${labelOf(edit.rowId)} is a built-in control; it stays where it is.`, { id: 'setup-tree-edit' });
      return;
    }
    const column = setup.customColumns.find((cc) => cc.id === edit.rowId);
    const oldParentId = column?.parent_ids?.at(-1) ?? null;
    const newParentId = edit.newParentId;
    if (newParentId !== oldParentId) {
      const parent = newParentId ? setup.customColumns.find((cc) => cc.id === newParentId) : null;
      const refusal = !column
        ? `"${labelOf(edit.rowId)}" is built in, so it cannot go into a group.`
        : newParentId && !(parent && isGroupColumn(parent, setup.customColumns))
          ? `Columns go only under a group column, and "${labelOf(newParentId)}" is not one (Add column → Group makes one).`
          : newParentId && column ? intoGroupRefusal(setup.customColumns, column.id, newParentId) : null;
      if (refusal) {
        toast.info(refusal, { id: 'setup-tree-edit' });
        return;
      }
    }
    const topLevelIds = () => {
      const ids = sortByPosition(setup.rows.filter((row) => row[POSITION_FIELD] !== undefined))
        .map((row) => String(row['id'] ?? ''))
        .filter((id) => id !== edit.rowId);
      const placement = edit.topLevelPlacement;
      const at = placement?.afterId ? ids.indexOf(placement.afterId) + 1 : placement?.beforeId ? ids.indexOf(placement.beforeId) : -1;
      ids.splice(at >= 0 ? at : ids.length, 0, edit.rowId);
      return ids;
    };
    const siblings = newParentId ? edit.childLists.get(newParentId) ?? [] : topLevelIds();
    localStore.setColumnOrder(targetId, columnOrderAfterMove(setup.rows, edit.rowId, newParentId, siblings));
    const customColumns = newParentId === oldParentId
      ? setup.customColumns
      : withColumnMoved(setup.customColumns, edit.rowId, newParentId, columnTreeMove(setup.customColumns, edit.rowId, newParentId)?.to ?? null);
    showViewRows(setupView(setupDataWithColumns(targetId, setup, customColumns)));
    const storedIds = new Set(setup.customColumns.map((cc) => cc.id));
    const at = siblings.indexOf(edit.rowId);
    const positionAfter = siblings.slice(0, Math.max(at, 0)).reverse().find((id) => storedIds.has(id)) ?? '';
    const positionBefore = at < 0 ? '' : siblings.slice(at + 1).find((id) => storedIds.has(id)) ?? '';
    if (!column || (newParentId === oldParentId && !positionAfter && !positionBefore)) return;
    placeColumnInTree(targetId, setup.customColumns, edit.rowId, newParentId, positionAfter, positionBefore).catch((err: unknown) => {
      logger.error({ err, columnId: edit.rowId, tableId: targetId }, 'columns setup: could not change the group of a column');
      showProblem(`Could not move "${labelOf(edit.rowId)}"${newParentId === oldParentId ? '' : newParentId ? ` into "${labelOf(newParentId)}"` : ' out of its group'}`, err);
      setRetryKey((key) => key + 1);
    });
  };

  applySetupTreeEditRef.current = applySetupTreeEdit;

  /** Delete key / row menu: the nodes; in the columns setup, the columns of the table being set up. */
  const requestRowsDelete = (rowIds: string[]) => {
    if (!access.allow(access.toDelete, rowIds)) return;
    if (!columnsSetupForTableId) {
      deletion.requestDelete(rowIds);
      return;
    }
    const unique = [...new Set(rowIds)].filter(Boolean);
    const deletable = (id: string) => {
      const column = targetCustomColsRef.current.find((cc) => cc.id === id);
      return Boolean(column) && id !== FULL_NAME_COL_ID && !isColumnReadOnly(column!);
    };
    const ids = unique.filter(deletable);
    if (ids.length < unique.length) toast.info('Built-in columns (#, Full Name, When Created…, Classes, +) cannot be deleted.');
    if (ids.length === 0) return;
    const labelOf = (id: string) => String(setupAllRowsRef.current.find((row) => String(row['id'] ?? '') === id)?.[FULL_NAME_COL_ID] ?? id);
    setPendingSetupDelete({ ids, labels: ids.map(labelOf) });
  };
  const confirmSetupDelete = () => {
    if (!pendingSetupDelete || !api || !columnsSetupForTableId) return;
    const { ids, labels } = pendingSetupDelete;
    setPendingSetupDelete(null);
    if (setupDataRef.current) showViewRows(setupView(setupDataWithoutColumns(columnsSetupForTableId, setupDataRef.current, ids)));
    Promise.all(ids.map((id) => api.deleteCustomColumn(id, columnsSetupForTableId)))
      .catch((err: unknown) => {
        logger.error({ err, ids, tableId: columnsSetupForTableId }, 'columns setup: delete columns failed');
        showProblem(`Could not delete ${ids.length === 1 ? `column "${labels[0]}"` : `${ids.length} columns`}`, err);
        setRetryKey((key) => key + 1);
      });
  };

  const openAddChildDialog = useCallback((parentId: string) => {
    if (isColumnsSetup) {
      // Columns setup: a child of a group column is a new column in that group.
      openAddColumnDialog(parentId);
      setRowMenu(null);
      return;
    }
    setRowMenu(null);
    if (!access.allowAdding([parentId])) return;
    setAddRowRelation({ parentIds: [parentId] });
    setShowAddRowDialog(true);
  }, [access, isColumnsSetup, openAddColumnDialog]);

  /** One node about to be deleted: what it holds, shown in the confirmation (read only) so nothing goes unseen. */
  const deletedNode = deletion.pending?.rootIds.length === 1
    ? rows.find((row) => String(row['id'] ?? '') === deletion.pending?.rootIds[0])
    : undefined;
  const deletedNodeValues = deletedNode && !isColumnsSetup ? nodeAttributeValues(allLeafColumns, deletedNode, {
    hasAttribute,
    valueOf: (row, col) => (isReferenceColumn(col) ? referenceLabel(row, col) : cellRuleValue(row, col, compiledExprs)),
    nameOfNode,
  }) : undefined;

  /** The attributes a new node of these classes has, offered in the Add dialog (all, hidden ones too). */
  const newNodeAttributesFor = useCallback(
    (classIds: string[]) => newNodeAttributes(allLeafColumns, classIds, { isEditable: (columnId) => isCellEditable(columnId), hasAttribute }),
    [allLeafColumns, isCellEditable, hasAttribute],
  );

  /** Create a row locally + on the server, attached under `relation` (null = root, appended). */
  const insertRow = useCallback((payload: AddRowPayload, relation: RowRelation | null) => {
    if (!api) return;
    // Columns setup: a new row is a new column of the table being set up.
    if (isColumnsSetup) {
      openAddColumnDialog(relation?.parentIds[0]);
      return;
    }
    if (!access.allowAdding(relation?.parentIds ?? [])) return;
    const classIds = payload.classIds ?? newNodeClassIds(relation?.parentIds ?? []);
    if (!allowUnder(relation?.parentIds ?? [], [nodeToBe(payload.title, classIds)])) return;
    // Created now (the server keeps this time even if the request is sent later).
    const now = new Date().toISOString();
    const newRowValues = {
      ...payload.values,
      [FULL_NAME_COL_ID]: payload.title, when_created: now,
      ...(tableId === TABLES_TABLE_ID ? {} : { [CLASSES_COL_ID]: classIds }),
    };
    // Matrix cells given in the Add dialog show on the row at once and are stored as matrix cells, after the create.
    const matrixShown: Record<string, Record<string, unknown>> = {};
    for (const { columnId, instanceId, value } of payload.matrixValues ?? []) {
      matrixShown[columnId] = { ...matrixShown[columnId], [instanceId]: value };
    }
    setRows((prev) => {
      const childRow = { id: payload.id, ...newRowValues, ...madeAt(now), ...matrixShown, [PARENT_CHILD_FIELD_ID]: [] };
      const insertAfterRow = (nextRows: DataRow[]) => {
        if (!relation?.afterSiblingId) return [...nextRows, childRow];
        const idx = nextRows.findIndex((row) => String(row['id'] ?? '') === relation.afterSiblingId);
        if (idx < 0) return [...nextRows, childRow];
        return [...nextRows.slice(0, idx + 1), childRow, ...nextRows.slice(idx + 1)];
      };
      if (!relation || relation.parentIds.length === 0) return insertAfterRow(prev);
      const parentIds = new Set(relation.parentIds);
      const nextRows = prev.map((row) => {
          const rowId = String(row['id'] ?? '');
          if (!parentIds.has(rowId)) return row;
          const existingIds = relationshipIds(row, PARENT_CHILD_FIELD_ID);
          const nextIds = childListWith(existingIds, relation, payload.id);
          return {
            ...row,
            [PARENT_CHILD_FIELD_ID]: nextIds,
          };
        });
      return insertAfterRow(nextRows);
    });
    setTotal((t) => t + 1);
    pushCreatedUndo(payload.title ? `Add "${payload.title}"` : 'Add a node', [payload.id]);
    const childrenWithIt = (parentId: string) => {
      const childIds = relationshipIds(rows.find((row) => String(row['id'] ?? '') === parentId), PARENT_CHILD_FIELD_ID);
      return childListWith(childIds, relation!, payload.id);
    };
    const [parentId, ...otherParentIds] = relation?.parentIds ?? [];
    api.createRow(tableId, payload.id, newRowValues, parentId ? placeAmong(parentId, childrenWithIt(parentId), payload.id) : undefined)
      .catch((error: unknown) => showProblem('Could not add the node', error));
    for (const { columnId, instanceId, value } of payload.matrixValues ?? []) {
      void api.setMatrixCell(tableId, payload.id, columnId, instanceId, value)
        .catch((err: unknown) => showProblem('Could not save a matrix value of the new node', err));
    }
    // A top-level sibling lands right below its neighbour in the manual order (queued after the create).
    if (!relation?.parentIds.length && relation?.afterSiblingId) {
      placeTopLevelRow(payload.id, relation.afterSiblingId, relation.beforeSiblingId ?? '');
    }
    if (relation?.parentIds.length) {
      setCollapsedRowIds((prev) => {
        const next = new Set(prev);
        relation.parentIds.forEach((parentId) => next.delete(parentId));
        return next;
      });
      // In every further one it is placed; in the first it was made.
      applyChildEdits(api, tableId, otherParentIds.map((id) => placeAmong(id, childrenWithIt(id), payload.id))
        .map((place) => ({ kind: 'place', parentId: place.parentId, itemId: payload.id, afterId: place.afterId ?? '', beforeId: place.beforeId ?? '' })))
        .catch((err: unknown) => showProblem('Could not attach child row', err));
    }
  }, [api, access, rows, tableId, isColumnsSetup, openAddColumnDialog, placeTopLevelRow, newNodeClassIds, allowUnder, pushCreatedUndo]);

  /** Makes an item picked in a reference cell before it existed: shown here at once if this table lists its class. */
  const createReferencedRow = (refTableId: string, { id, label, newClassId }: PickerItem) => {
    if (!newClassId) return;
    const now = new Date().toISOString();
    const values = { [FULL_NAME_COL_ID]: label, when_created: now, [CLASSES_COL_ID]: [newClassId] };
    addReferenceRow(refTableId, { id, ...values, ...madeAt(now), [PARENT_CHILD_FIELD_ID]: [] });
    if (refTableId === tableId) insertRow({ id, title: label, classIds: [newClassId] }, ROOT_RELATION);
    else api?.createRow(refTableId, id, values);
  };

  /** Adds the row from the Add-row dialog; returns where it went (for focusing it). */
  const handleAddRowConfirm = useCallback((payload: AddRowPayload): RowRelation | null => {
    const chosenParent = payload.parentId === undefined ? undefined : payload.parentId;
    const relation = chosenParent === undefined ? addRowRelation : chosenParent ? childRelation([chosenParent]) : ROOT_RELATION;
    insertRow(payload, relation);
    // An ancestor of the zoomed node is outside this view: say where the new node went.
    if (chosenParent !== undefined && chosenParent !== (zoomRowId ?? null)) {
      const parent = chosenParent ? rows.find((row) => String(row['id'] ?? '') === chosenParent) : undefined;
      toast.success(`Added "${payload.title}" under ${parent ? `"${rowTitle(parent)}"` : 'the top level'}`);
    }
    closeAddRowDialog();
    wrapperRef.current?.focus({ preventScroll: true });
    return relation;
  }, [addRowRelation, closeAddRowDialog, insertRow, rows, zoomRowId]);

  const outliner = useOutliner({
    api: isColumnsSetup ? null : api,
    applyTreeEditInstead: isColumnsSetup ? applySetupTreeEdit : null,
    tableId,
    treeRows,
    rows,
    setRows,
    pushMoveUndo,
    groupUndo: undoHistory.group,
    undoOrRedo,
    expandRows: (rowIds) => setCollapsedRowIds((prev) => {
      const next = new Set(prev);
      rowIds.forEach((rowId) => next.delete(rowId));
      return next;
    }),
    animateRows: (update) => changeRowsAnimated(wrapperRef.current, update),
    visibleLeafColumns: selectableColumns,
    cursorPos,
    setCursorPos,
    setSelectedKeys,
    editingCell,
    setEditingCell,
    readEditorText: () => cellEditorRef.current?.textContent ?? null,
    commitEdit,
    focusGrid: () => wrapperRef.current?.focus({ preventScroll: true }),
    isCellEditable,
    selectedTreeRowIds,
    toggleDone,
    access,
    insertRow,
    mayGoUnder: (parentId, rowIds) => isColumnsSetup || allowUnder([parentId], rows.filter((row) => rowIds.includes(String(row['id'] ?? '')))),
    asksForValues: (parentIds) => !isColumnsSetup && newNodeAttributesFor(newNodeClassIds(parentIds)).some((column) => column.required),
    openAddRowDialog: (relation) => {
      setAddRowRelation(relation);
      setShowAddRowDialog(true);
    },
    moveRowBy,
    placeTopLevelRow,
    viewRootId: zoomRowId,
    zoomIntoRow: (rowId) => zoomIntoRow(rowId),
  });

  const cellFlagsRef = useRef(cellFlags);
  cellFlagsRef.current = cellFlags;
  const handleFlagsChangeRef = useRef<(toSet: Record<string, string>, toDelete: string[]) => void>(() => {});
  const handleFlagsChange = useCallback((toSet: Record<string, string>, toDelete: string[]) => {
    if (!api) return;
    // Undo: every touched key back to its flag before (or none).
    const before = cellFlagsRef.current;
    const touched = [...Object.keys(toSet), ...toDelete];
    const restore = Object.fromEntries(touched.filter((key) => before[key]).map((key) => [key, before[key]]));
    const clear = touched.filter((key) => !before[key]);
    undoHistory.push({
      label: toDelete.length > 0 && Object.keys(toSet).length === 0 ? 'Remove flag' : 'Flag',
      undo: () => handleFlagsChangeRef.current(restore, clear),
      redo: () => handleFlagsChangeRef.current(toSet, toDelete),
    });
    setCellFlags((prev) => {
      const next = { ...prev, ...toSet };
      toDelete.forEach((k) => delete next[k]);
      return next;
    });
    Object.entries(toSet).forEach(([key, classId]) => {
      api.upsertFlag(key, classId, tableId).catch((err: unknown) => logger.error({ err, key }, 'flag: could not queue it'));
    });
    toDelete.forEach((key) => {
      api.deleteFlag(key, tableId).catch((err: unknown) => logger.error({ err, key }, 'flag: could not queue its removal'));
    });
  }, [api, tableId, undoHistory]);
  handleFlagsChangeRef.current = handleFlagsChange;

  const cellRemarksRef = useRef(cellRemarks);
  cellRemarksRef.current = cellRemarks;
  /** A remark shown at once and queued (no undo step of its own). */
  const putRemark = useCallback((id: string, kind: 'note' | 'comment', body: string, targets: RemarkTarget[]) => {
    const optimistic: ApiRemark = { id, body, kind, is_private: false, user_ids_can_read: [], resolved_at: null, targets };
    setCellRemarks((prev) => {
      const next = { ...prev };
      for (const t of targets) {
        const key = `${t.row_id}:${t.column_id}`;
        next[key] = [...(next[key] ?? []).filter((remark) => remark.id !== id), optimistic];
      }
      return next;
    });
    api?.upsertRemark(id, kind, body, targets.map((target) => ({ ...target, table_id: tableId })))
      .catch((error: unknown) => logger.error({ error: String(error), remarkId: id }, 'remark: could not queue it'));
  }, [api, tableId]);
  putRemarkRef.current = putRemark;
  const saveRemarkRef = useRef<(targets: RemarkTarget[], kind: 'note' | 'comment', body: string, existingId: string | null) => void>(() => {});
  const saveRemark = useCallback((
    targets: RemarkTarget[],
    kind: 'note' | 'comment',
    body: string,
    existingId: string | null,
  ) => {
    if (!api) return;
    // Undo: the remark as it was (or gone, when this created it); redo: this save again.
    const previous = existingId
      ? Object.values(cellRemarksRef.current).flat().find((remark) => remark.id === existingId)
      : undefined;
    const pushRemarkUndo = (id: string) => {
      if (!previous && !body.trim()) return;
      undoHistory.push({
        label: !body.trim() ? `Delete ${kind}` : previous ? `Edit ${kind}` : `Add ${kind}`,
        undo: () => saveRemarkRef.current(targets, previous?.kind ?? kind, previous?.body ?? '', id),
        redo: () => saveRemarkRef.current(targets, kind, body, id),
      });
    };
    if (!body.trim()) {
      if (existingId) pushRemarkUndo(existingId);
      if (existingId) {
        api.deleteRemark(existingId);
        setCellRemarks((prev) => {
          const next = { ...prev };
          for (const t of targets) {
            const key = `${t.row_id}:${t.column_id}`;
            const filtered = (next[key] ?? []).filter((r) => r.id !== existingId);
            if (filtered.length > 0) next[key] = filtered; else delete next[key];
          }
          return next;
        });
      }
      return;
    }
    const rid = existingId ?? newId();
    pushRemarkUndo(rid);
    putRemark(rid, kind, body, targets);
  }, [api, undoHistory, putRemark]);
  saveRemarkRef.current = saveRemark;
  useRemarkQuoteHighlights(wrapperRef, cellRemarks);

  // ── Render ─────────────────────────────────────────────────────────────────

  const isDownloading = loading || bootstrapping;
  /** What is on its way, or why it has not come yet (it is tried again until it does). */
  const loadingLabel = fetchProblem
    ? <LoadingLabel label={`${fetchProblem.reason} Trying again…`} className={fetchProblem.kind === 'connection' ? '' : 'loading-label-problem'} />
    : <LoadingLabel label="Loading rows…" />;
  /**
   * The row showing the open editor: the edited node where it is now. Rows can move during an edit (a new
   * node's row once the server's page arrives, a remote change), and the editor must move with its node.
   */
  const editingRowIndex = !editingCell ? -1
    : treeRows[editingCell.rowIndex]?.rowId === editingCell.rowId ? editingCell.rowIndex
      : treeRows.findIndex((treeRow) => treeRow.rowId === editingCell.rowId);

  const changeNames: ChangeNames = { node: findNode, columnLabel: shownColumnLabel, tableTitle: (id) => api?.tableTitle(id) };
  changeNamesRef.current = changeNames;

  /** Everything the Properties dialog shows about the open node (null when closed or the row is gone). */
  const nodeProperties = ((): NodeProperties | null => {
    if (!propertiesRowId) return null;
    const row = rows.find((candidate) => String(candidate['id'] ?? '') === propertiesRowId);
    if (!row) return null;
    const tracked = timeTracking.trackedSeconds(propertiesRowId);
    const url = typeof window === 'undefined' ? ''
      : `${window.location.origin}${window.location.pathname}#${encodeURIComponent(propertiesRowId)}--${encodeURIComponent(FULL_NAME_COL_ID)}`;
    return {
      row,
      tableId,
      badges: rowClassBadges(row),
      effectiveBadges: classIdsBadges(effectiveClassIds(row, classDataRows)),
      parents: rows.filter((candidate) => relationshipIds(candidate, PARENT_CHILD_FIELD_ID).includes(propertiesRowId)),
      childCount: relationshipIds(row, PARENT_CHILD_FIELD_ID).length,
      descendantCount: descendantIds(rows, propertiesRowId).size,
      tracked: tracked > 0 ? formatDuration(tracked) : null,
      timerRunning: timeTracking.isRunning(propertiesRowId),
      url,
    };
  })();

  // ── Body rows: each renders again only when something it shows changed ─────
  // (MemoRow). A cursor move then re-renders two rows, not the whole table.

  /** Selected cell keys of each row (by path key), joined: what a row's selection look depends on. */
  const selectedKeysByRow = useMemo(() => {
    const byRow = new Map<string, string>();
    for (const key of selectedSet) {
      const pathKey = cellKeyRowId(key);
      if (pathKey !== null) byRow.set(pathKey, `${byRow.get(pathKey) ?? ''}|${key}`);
    }
    return byRow;
  }, [selectedSet]);
  const columnHighlightCss = useMemo(() => bodyColumnHighlightCss(selectedCols), [selectedCols]);

  // ── Others' cursors (and they see this page's), live ──────────────────────
  const presenceCursor = useMemo((): CellAt | null => {
    const rowId = cursorPos ? treeRows[cursorPos.row]?.rowId : undefined;
    const colId = cursorPos ? selectableColumns[cursorPos.col]?.id : undefined;
    if (!rowId || !colId) return null;
    // On '#': the node's name stands for the whole row.
    return { rowId, colId: colId === ROW_NUM_COL_ID ? FULL_NAME_COL_ID : colId };
  }, [cursorPos, treeRows, selectableColumns]);
  const presenceSelection = useMemo(
    () => selectedKeys.map(cellOfKey).filter((cell): cell is CellAt => cell !== null && cell.colId !== ROW_NUM_COL_ID),
    [selectedKeys],
  );
  const othersCursors = useTablePresence(isColumnsSetup ? null : api, tableId, presenceCursor, presenceSelection);
  const othersCursorsStyle = useMemo(() => othersCursorsCss(othersCursors), [othersCursors]);
  /** New on every render: the row with the open editor renders every time (its handlers must be current). */
  const everyRender = {};
  // Not cellKey: a row asks it only for its own key, which follows its treeRow. Rule tooltips depend on every row
  // (peers) only when the view has rules; without, on the row's own values.
  const sharedRowDeps = [
    visibleLeafColumns, treeColumnId, cellFlags, cellRemarks, rowClasses, classBadgeById,
    cellRules.hasRules ? cellRules.failureTitle : null,
    frozenLeftByColumn, flashedCells, deletingCols, anyRowHasChildren, showRowNumbers, showAddColumn,
    isCellEditable, access, hasAttribute, compiledExprs, referenceLabel, Boolean(onOpenClass), Boolean(onRowClick), columnColors, colorScaleRanges, numberFormats,
  ];
  const bodyRowDeps = (treeRow: TreeRow, rowIndex: number): unknown[] => [
    ...sharedRowDeps,
    treeRow,
    rowIndex,
    selectedKeysByRow.get(treeRow.pathKey) ?? '',
    selectedRows.has(treeRow.pathKey),
    cursorPos?.row === rowIndex,
    deletingRows.has(treeRow.rowId),
    leadingRowIds.has(treeRow.rowId),
    cutRowIds.has(treeRow.rowId),
    rowDrag.activeRow?.pathKey === treeRow.pathKey,
    rowDrag.dropIndicator?.pathKey === treeRow.pathKey ? rowDrag.dropIndicator.edge : null,
    timeTracking.isRunning(treeRow.rowId),
    classRules.misplaced.get(treeRow.pathKey),
    trackedLabel(treeRow.rowId),
    treeRow.depth === 0 ? ancestorPathKey(treeRow.rowId) : '',
    rowIndex === editingRowIndex ? everyRender : null,
  ];

  /** Event handlers of body rows, as of this render: a row that skipped renders still acts on the current state. */
  const rowEventsNow = {
    explainLocked,
    openHistory,
    selectKey,
    selectLine,
    rowNumberMenu: (e: React.MouseEvent, treeRow: TreeRow, rowIndex: number) => {
      e.preventDefault();
      const { rowId } = treeRow;
      // Right-click inside the selection keeps it (the menu acts on all selected rows).
      if (!selectedRows.has(treeRow.pathKey)) selectLine(cellKey(rowIndex, ROW_NUM_COL_ID), 'row', false);
      const rowIds = selectedRows.has(treeRow.pathKey) ? rowWithSelection(rowId) : [rowId];
      openRowMenuAt(rowId, { bottom: e.clientY, left: e.clientX, top: e.clientY }, rowIds);
    },
    cellClick: (e: React.MouseEvent, bodyKey: string, rowId: string) => {
      selectKey(bodyKey, e.metaKey || e.ctrlKey, e.shiftKey);
      onRowClick?.(rowId);
    },
    cellDoubleClick: (e: React.MouseEvent, rowIndex: number, rowId: string, row: DataRow, col: Column) => {
      if (col.id === CLASSES_COL_ID) {
        e.stopPropagation();
        openClassEditor(rowId, { top: e.clientY, left: e.clientX });
        return;
      }
      if (explainLocked(col.id, rowId)) return;
      // A yes/no cell toggles on a double-click (a double tap), as on Enter; never on a single press.
      if (isBooleanColumn(col)) {
        e.stopPropagation();
        saveCellValue(rowIndex, rowId, col.id, nextBooleanValue(col, rowVal(row, col.id, col.sourcePath)));
        return;
      }
      if (isRatingColumn(col) || isFileColumn(col)) return;
      e.stopPropagation();
      if (isReferenceColumn(col)) {
        openReferenceEditor(rowIndex, rowId, col.id, { top: e.clientY, left: e.clientX });
        return;
      }
      openCellEditor(rowIndex, rowId, row, col);
    },
    cellMenu: (e: React.MouseEvent, rowIndex: number, rowId: string, col: Column, bodyKey: string) => {
      if (rowIndex === editingRowIndex && editingCell?.colId === col.id) return;
      e.preventDefault();
      e.stopPropagation();
      const isSelected = selectedSet.has(bodyKey);
      const selBodyKeys = selectedKeys.filter((k) => k.startsWith('cell:'));
      const targets: CellTarget[] = (isSelected && selBodyKeys.length > 1)
        ? selBodyKeys.map((k) => ({ rowId: treeRows[rowIndexOfKey(k)]?.rowId ?? '', colId: k.split(':')[2] }))
        : [{ rowId, colId: col.id }];
      setCellMenu({ anchor: { top: e.clientY + window.scrollY, left: e.clientX + window.scrollX }, targets, returnFocusKey: bodyKey });
      setCellMenuMode('menu');
      setDraftText('');
    },
    saveCellValue,
    resizerDown: handleResizerPointerDown,
    addColumnMenu: openAddColumnMenuAt,
    openClass: (classId: string, name: string) => onOpenClass?.(classId, name),
  };
  const rowEvents = useRef(rowEventsNow);
  rowEvents.current = rowEventsNow;

  /** One row of the table body (rendered through MemoRow: only when its bodyRowDeps changed). */
  const renderBodyRow = (treeRow: TreeRow, rowIndex: number) => {
    const { row, rowId } = treeRow;
    const ancestorPath = treeRow.depth === 0 ? ancestorPathOf.get(rowId) : undefined;
    return (
      <tr
        className={[
          treeRow.depth > 0 ? 'tree-child-row' : '',
          deletingRows.has(rowId) ? 'row-deleting' : '',
          rowDrag.activeRow?.pathKey === treeRow.pathKey ? 'row-dragging' : '',
          isDone(row) ? 'row-done' : '',
          leadingRowIds.has(rowId) ? 'row-leading' : '',
          rowDrag.dropIndicator?.pathKey === treeRow.pathKey ? `row-drop-${rowDrag.dropIndicator.edge}` : '',
          cutRowIds.has(rowId) ? 'row-cut' : '',
        ].filter(Boolean).join(' ') || undefined}
        data-tree-depth={treeRow.depth}
        data-path-key={treeRow.pathKey}
        data-row-id={rowId}
        style={{
          ...(onRowClick ? { cursor: 'pointer' } : {}),
          // Drop marker in the tree column starts at the depth the dragged node lands at (a sibling's).
          ...(rowDrag.dropIndicator?.pathKey === treeRow.pathKey ? { '--drop-depth': treeRow.depth } as React.CSSProperties : {}),
        }}
      >
        {showRowNumbers && (
          <td
            key={ROW_NUM_COL_ID}
            data-key={cellKey(rowIndex, ROW_NUM_COL_ID)}
            className={[
              'sticky-col row-num-td',
              selectedRows.has(treeRow.pathKey) || cursorPos?.row === rowIndex ? 'row-highlight' : '',
              selectedSet.has(cellKey(rowIndex, ROW_NUM_COL_ID)) ? 'cell-selected' : '',
            ].filter(Boolean).join(' ')}
            style={{ left: 0 }}
            title="Select the whole row (right-click: node menu)"
            onClick={(e) => rowEvents.current.selectLine(cellKey(rowIndex, ROW_NUM_COL_ID), 'row', e.metaKey || e.ctrlKey, e.shiftKey)}
            onContextMenu={(e) => rowEvents.current.rowNumberMenu(e, treeRow, rowIndex)}
          >
            {rowIndex + 1}
            <NodeRemarkDot remarks={cellRemarks[`${rowId}:${NODE_REMARK_COLUMN_ID}`]} />
          </td>
        )}
        {visibleLeafColumns.map((col: Column, colIdx: number) => {
          const bodyKey = cellKey(rowIndex, col.id);
          const noteKey = `${rowId}:${col.id}`;
          const isClassesColumn = col.id === CLASSES_COL_ID;
          const isTreeControlCell = col.id === treeColumnId;
          const flagClassId = cellFlags[noteKey];
          const flagClass = flagClassId ? rowClasses.find((c) => c.id === flagClassId) : undefined;
          const flagStyle: React.CSSProperties | undefined = flagClass?.color
            ? { background: `${flagClass.color}1a`, boxShadow: `inset 3px 0 0 ${flagClass.color}` }
            : undefined;
          const ruleTitle = cellRules.failureTitle(treeRow, col);
          const conflict = conflictOfCell(row, col.id);
          const colors = columnColors.get(col.id);
          const colorValue = colors && cellRuleValue(row, col, compiledExprs);
          const color = colors && cellColor(colors.rules, colorValue, row);
          // Numbers no rule colors: their shade on the column's color scale.
          const shade = colors?.scale && !color ? scaleShade(colors.scale, colorValue, colorScaleRanges.get(col.id) ?? null) : undefined;
          return (
            <td
              key={bodyKey}
              data-key={bodyKey}
              data-row={rowId}
              data-col={col.id}
              tabIndex={-1}
              title={ruleTitle ?? (hasAttribute(row, col.id) ? undefined : `“${col.label}” is not an attribute of this item’s classes (edit it to add it to a class)`)}
              aria-invalid={ruleTitle ? true : undefined}
              className={[
                ruleTitle ? 'cell-invalid' : '',
                hasAttribute(row, col.id) ? '' : 'cell-no-attribute',
                conflict ? 'cell-conflict' : '',
                color ? `cell-color-${color}` : '',
                shade ? 'cell-scaled' : '',
                selectedSet.has(bodyKey)
                  ? 'cell-selected'
                  // The selected columns' tint comes from bodyColumnHighlightCss (rows need not re-render for it).
                  : selectedRows.has(treeRow.pathKey) ? 'row-highlight' : '',
                col.isFrozen ? 'sticky-col' : '',
                isTreeControlCell ? 'tree-control-td' : '',
                isClassesColumn ? 'classes-col-td' : '',
                deletingCols.has(col.id) ? 'col-deleting-cell' : '',
                flashedCells.has(`${rowId}:${col.id}`) ? 'cell-flash' : '',
                isNumericCell(col, rowVal(row, col.id, col.sourcePath)) ? 'cell-numeric' : '',
              ].filter(Boolean).join(' ') || undefined}
              style={{ ...(col.isFrozen ? { left: frozenLeftByColumn.get(col.id) ?? 0 } : undefined), ...flagStyle, ...(shade ? { '--cell-shade': shade } as React.CSSProperties : undefined) }}
              onClick={(e) => rowEvents.current.cellClick(e, bodyKey, rowId)}
              onDoubleClick={(e) => rowEvents.current.cellDoubleClick(e, rowIndex, rowId, row, col)}
              onContextMenu={(e) => rowEvents.current.cellMenu(e, rowIndex, rowId, col, bodyKey)}
            >
              {/* Row controls and text share one vertical center; other cells ignore the wrapper. */}
              <div className={isTreeControlCell ? 'tree-cell-layout' : 'contents'}>
              {isTreeControlCell && (
                <span className="tree-row-controls" style={{ paddingLeft: `calc(${treeRow.depth} * var(--tree-indent))` }}>
                  {treeRow.depth > 0 && (
                    <span className="tree-indent-guides" style={{ '--tree-depth': treeRow.depth } as React.CSSProperties} aria-hidden />
                  )}
                  {treeRow.hasChildren ? (
                    <button
                      type="button"
                      className="tree-expand-button"
                      aria-label={treeRow.isExpanded ? 'Collapse row' : 'Expand row'}
                      title={treeRow.isExpanded ? 'Collapse row' : 'Expand row'}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCollapsedRowIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(rowId)) next.delete(rowId);
                          else next.add(rowId);
                          return next;
                        });
                      }}
                    >
                      {treeRow.isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                  ) : anyRowHasChildren && (
                    <span className="tree-expand-spacer" />
                  )}
                  <RowBulletButton
                    pathKey={treeRow.pathKey}
                    label={`Row actions for ${rowTitle(row)}`}
                    badges={rowClassBadges(row)}
                    timing={timeTracking.isRunning(rowId)}
                    trackedLabel={trackedLabel(rowId)}
                    misplaced={classRules.misplaced.get(treeRow.pathKey)}
                    dragDisabled={(tableId === CLASSES_TABLE_ID && inheritanceTreeView) || !access.may('edit', [rowId])}
                    onClick={(e) => {
                      e.stopPropagation();
                      openRowMenuAt(rowId, e.currentTarget.getBoundingClientRect());
                    }}
                  />
                </span>
              )}
              {conflict && (
                <ConflictMark conflict={conflict} column={col.label} onOpen={() => rowEvents.current.openHistory(rowId, col.id)} />
              )}
              <span className={isTreeControlCell ? `tree-cell-content${ancestorPath ? ' tree-cell-content-with-path' : ''}` : undefined}>
                {isTreeControlCell && ancestorPath && (
                  <RowAncestorPath tableId={tableId} path={ancestorPath} badgesOf={rowClassBadges} />
                )}
                {isClassesColumn ? (
                  <div className="classes-cell-chips">
                    {rowClassIds(row).map((classId) => {
                      const cls = rowClasses.find((candidate) => candidate.id === classId);
                      if (!cls) return null;
                      const chipStyle = coloredStyle(cls.color ?? DEFAULT_CLASS_COLOR);
                      return onOpenClass ? (
                        <button
                          key={classId}
                          type="button"
                          className="row-class-chip row-class-chip-link"
                          style={chipStyle}
                          title={`Open the table of ${cls.name} nodes`}
                          onMouseDown={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onClick={(e) => { e.stopPropagation(); rowEvents.current.openClass(cls.id, cls.name); }}
                        >
                          {cls.name}
                        </button>
                      ) : (
                        <span key={classId} className="row-class-chip" style={chipStyle}>
                          {cls.name}
                        </span>
                      );
                    })}
                  </div>
                ) : editingCell && rowIndex === editingRowIndex && (editingCell.colId === col.id || editingCell.colId === valueNoteField(col.id)) ? (
                  <>
                  <CellEditor
                    key={`editor:${editingCell.rowId}:${editingCell.colId}`}
                    // An editor re-created mid-edit gets back what was typed, not the original.
                    value={(editDraftRef.current?.edit === editingCell ? editDraftRef.current.text : null) ?? editingCell.value}
                    elementRef={(el) => { cellEditorRef.current = el; }}
                    // Over the cell, its text exactly where the cell's was (tree column: after the indent). On a phone
                    // it floats over everything (toolbars, the + button), kept over its cell and in sight.
                    floating={touchLayout}
                    onPrepared={(el) => {
                      const cellOf = () => wrapperRef.current?.querySelector<HTMLElement>(`td[data-key="${CSS.escape(bodyKey)}"]`) ?? null;
                      const td = cellOf();
                      if (td) placeCellEditor(el, td);
                      if (touchLayout) floatOverCell(el, cellOf);
                    }}
                    imagesRefused={editingCell.colId !== col.id || imagePasteKind(col) === 'text' ? undefined : `${col.label} can't hold images.`}
                    timestamp={editingCell.colId === col.id && isTimestampColumn(col)}
                    placeholder={editingCell.colId === col.id ? undefined : `Note on the ${col.label} value`}
                    aria-label={editingCell.colId === col.id ? undefined : `Note on the ${col.label} value`}
                    onInput={(text) => { editDraftRef.current = { edit: editingCell, text }; }}
                    onBlur={commitEdit}
                    onSave={saveEditInPlace}
                    onRemarkOnSelection={remarkOnSelection}
                    onKeyDown={(e) => {
                      if (outliner.handleEditorKey(e)) return true;
                      if (outlinerNameKey(e)) return true;
                      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
                        && editingCell.colId === FULL_NAME_COL_ID && settings$.value.nameEditing === 'outliner') {
                        e.preventDefault();
                        outliner.addBelowFromEditor();
                        return true;
                      }
                      return false;
                    }}
                    onCommit={() => { if (commitEdit()) wrapperRef.current?.focus({ preventScroll: true }); }}
                    onCancel={() => { cancelEdit(); wrapperRef.current?.focus({ preventScroll: true }); }}
                    savedText={editingCell.value}
                  />
                  {editingRuleOptions && <RuleOptions options={editingRuleOptions} onPick={pickRuleOption} />}
                  </>
                ) : isFileColumn(col) ? (
                  <FileCell
                    files={fileRefsOf(rowVal(row, col.id, col.sourcePath))}
                    editable={isCellEditable(col.id, rowId)}
                    onChange={(files) => rowEvents.current.saveCellValue(rowIndex, rowId, col.id, files)}
                  />
                ) : isBooleanColumn(col) ? (
                  <span className="table-checkbox-cell table-checkbox-editable">
                    <BooleanCheckbox
                      value={rowVal(row, col.id, col.sourcePath)}
                      triState={isTriStateColumn(col)}
                      label={col.label}
                      lockedReason={hasAttribute(row, col.id) ? whyNotEditable(col.id, rowId) : null}
                    />
                  </span>
                ) : isTriangularTypes(col.types) ? (
                  <TriangularCell value={rowVal(row, col.id, col.sourcePath)} />
                ) : isRatingColumn(col) && isCellEditable(col.id, rowId) ? (
                  <RatingStars
                    value={rowVal(row, col.id, col.sourcePath)}
                    max={ratingMaxOf(col.types)}
                    onChange={(value) => rowEvents.current.saveCellValue(rowIndex, rowId, col.id, value)}
                  />
                ) : (
                  <span className="cell-clamp" title={formulaOfCell(row, col.id)}>
                    <CellContent
                      row={row}
                      colId={col.id}
                      sourcePath={col.sourcePath}
                      types={col.types}
                      formatNumericStrings={isNumericColumn(col)}
                      numberFormat={numberFormats.get(col.id)}
                      compiledExpr={compiledExprs.get(col.id)}
                      hasNote={cellRemarks[noteKey]?.some((r) => r.kind === 'note') ?? false}
                      hasComment={cellRemarks[noteKey]?.some((r) => r.kind === 'comment') ?? false}
                      referenceNodes={isReferenceColumn(col) ? referenceNodes(row, col) : undefined}
                    />
                  </span>
                )}
                {!(editingCell && rowIndex === editingRowIndex) && takesValueNotes(col) && <ValueNote note={valueNoteOf(row, col.id)} />}
              </span>
              </div>
              <div
                className="resizer"
                onPointerDown={(e) => {
                  // A touch resizes a column only by its header: on a cell it scrolls or selects.
                  if (e.pointerType === 'touch') return;
                  e.stopPropagation();
                  rowEvents.current.resizerDown(e, col.id);
                }}
              />
            </td>
          );
        })}
        {showAddColumn && <td
          key="__add-col__"
          data-key={cellKey(rowIndex, ADD_COL_VIRTUAL_ID)}
          data-col={ADD_COL_VIRTUAL_ID}
          className={['add-col-td', selectedSet.has(cellKey(rowIndex, ADD_COL_VIRTUAL_ID)) ? 'cell-selected' : ''].filter(Boolean).join(' ')}
          onClick={(e) => rowEvents.current.selectKey(cellKey(rowIndex, ADD_COL_VIRTUAL_ID), e.metaKey || e.ctrlKey, e.shiftKey)}
          onContextMenu={(e) => rowEvents.current.addColumnMenu(e)}
        />}
      </tr>
    );
  };

  return (
    <>
      <SyncStatus api={api} hasUnsavedInput={hasUnsavedInput} isDownloading={isDownloading} tableId={tableId} badgesFor={classIdsBadges} names={changeNames} />
      {isGlobalSearchOpen && (
        <GlobalSearchDialog
          query={globalSearchQuery}
          onQueryChange={setGlobalSearchQuery}
          scope={globalSearchScope}
          onScopeChange={setGlobalSearchScope}
          results={globalSearchResults}
          closest={closestMatches.closest}
          closestLoading={closestRows.loading}
          recent={recent}
          allRowSearch={allRowSearch}
          isSettling={isGlobalSearchSettling}
          onActivate={activateGlobalSearchResult}
          onCreateNode={isColumnsSetup ? undefined : (name) => {
            closeGlobalSearch();
            openAddNodeDialog(name);
          }}
          onCreateColumn={(name) => {
            closeGlobalSearch();
            setAddColInitialName(name);
            openAddColumnDialog();
          }}
          badgesFor={classIdsBadges}
          onClose={closeGlobalSearch}
          // Back to the table, unless a dialog opened from the search ("+ New node") has the focus.
          restoreFocus={() => { if (!document.activeElement || document.activeElement === document.body) wrapperRef.current?.focus({ preventScroll: true }); }}
          continueTyping={searchOpenedByTyping}
        />
      )}
      <InSlot slot={tableBarSlot}>
      <div className="table-bar">
        <NodeBreadcrumb
          zoomPath={zoomRowId ? zoomPath : null}
          selectedPath={selectedPath}
          badgesOf={rowClassBadges}
          onNavigate={(rowId) => rowId !== zoomRowId && zoomTo(rowId)}
          onNodeMenu={(rowId, at) => openRowMenuAt(rowId, at)}
        />
        {!isColumnsSetup && (
          <button type="button" className="summary-add table-bar-slideshow-button" title={`Slideshow: the nodes one at a time (${commandHint('slideshow')})`} aria-label="Slideshow" onClick={openSlideshow}>
            <Presentation size={16} aria-hidden />
          </button>
        )}
        {onSummaryChange && !isColumnsSetup && (
          <div className="table-bar-totals">
            {conflicts.length > 0 && (
              <button type="button" className="conflicts-button" onClick={() => openHistory()} title="Cells changed in two ways at once: choose which value to keep">
                <Split size={14} aria-hidden />{conflicts.length === 1 ? '1 conflict' : `${conflicts.length} conflicts`}
              </button>
            )}
            <PivotButton
              pivots={pivots}
              onChange={(pivotId, setup) => onSummaryChange(pivotId, 'pivot', setup)}
              columns={allLeafColumns}
              rows={summaryResults.shownRows}
              totalRows={Math.max(total - hiddenRowIds.size, summaryResults.rowCount)}
              readCell={pivotCell}
            />
            <SummaryBar summaries={summaries} resultOf={summaryResults.resultOf} rowCount={summaryResults.rowCount} onChange={onSummaryChange} />
          </div>
        )}
        {/* Phones: the slideshow and pivot buttons above give their bar space to the totals and
            live in this menu instead (CSS shows one or the other). */}
        <TableBarMenu
          onSlideshow={isColumnsSetup ? undefined : openSlideshow}
          slideshowHint={commandHint('slideshow')}
        >
          {onSummaryChange && !isColumnsSetup && (
            <PivotButton
              variant="menu"
              pivots={pivots}
              onChange={(pivotId, setup) => onSummaryChange(pivotId, 'pivot', setup)}
              columns={allLeafColumns}
              rows={summaryResults.shownRows}
              totalRows={Math.max(total - hiddenRowIds.size, summaryResults.rowCount)}
              readCell={pivotCell}
            />
          )}
        </TableBarMenu>
      </div>
      </InSlot>
      {rows.length === 0 && columns.length === 0 ? (
        loading
          ? <div className="table-loading-state">{loadingLabel}</div>
          : <div className="table-empty-state">No rows yet. Use the column menu to add a column.</div>
      ) : (
      <>
      <TagClickContext.Provider value={filterByTag}>
      <DndContext
        sensors={rowDrag.sensors}
        autoScroll={ROW_DRAG_AUTO_SCROLL}
        onDragStart={rowDrag.onDragStart}
        onDragEnd={rowDrag.onDragEnd}
        onDragCancel={rowDrag.onDragCancel}
      >
      <div className="tree-table-container" style={cellMaxHeightStyle(maxCellLines)}>
        {loading && !showingCopy && (
          <div className="table-loading-overlay">{loadingLabel}</div>
        )}
        <div
          ref={wrapperRef}
          className="tree-table-wrap"
          tabIndex={0}
          onKeyDown={handleTableKeyDown}
          onMouseDownCapture={handleTableMouseDownCapture}
          onMouseDown={handleTableMouseDown}
          onMouseOver={handleTableMouseOver}
          onClickCapture={handleTableClickCapture}
          style={{ outline: 'none' }}
        >
          {/* Receives Ctrl+V (see pasteFromClipboard): only an editable element gets the clipboard's HTML. */}
          <div ref={pasteCatcherRef} className="paste-catcher" contentEditable suppressContentEditableWarning tabIndex={-1} aria-hidden onPaste={pasteFromClipboard} />
          {columnHighlightCss && <style>{columnHighlightCss}</style>}
          {othersCursorsStyle && <style>{othersCursorsStyle}</style>}
          <FillHandle
            scrollerRef={wrapperRef}
            cornerKey={fillCornerKey}
            layoutKey={`${treeRows.length}:${tableWidth}:${JSON.stringify(columnWidths)}`}
            onDragStart={fillHandleStart}
            onDragOver={fillHandleOver}
            onDragEnd={fillHandleEnd}
          />
          <table className="tree-table" style={{ width: tableWidth }}>
            <colgroup>
              {showRowNumbers && (
                <col key={ROW_NUM_COL_ID} style={{ width: `${rowNumColWidth}px`, minWidth: `${rowNumColWidth}px` }} />
              )}
              {visibleLeafColumns.map((col) => (
                <col
                  key={col.id}
                  style={{
                    width: deletingCols.has(col.id) ? '0px' : col.id === spareWidthColumnId ? 'auto' : `${drawnColumnWidth(col)}px`,
                    minWidth: deletingCols.has(col.id) ? '0px' : col.id === spareWidthColumnId && touchLayout ? `${drawnColumnWidth(col)}px` : '8px',
                    transition: 'width 0.3s ease-out, min-width 0.3s ease-out',
                  }}
                />
              ))}
              {showAddColumn && <col key="__add-col__" style={{ width: `${ADD_COL_WIDTH}px` }} />}
            </colgroup>
            <thead>
              {headerRows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {showRowNumbers && rowIndex === 0 && (
                    <th
                      key={ROW_NUM_COL_ID}
                      data-key={ROW_NUM_HEADER_KEY}
                      rowSpan={headerRows.length > 1 ? headerRows.length : undefined}
                      className={['sticky-col row-num-th', selectedSet.has(ROW_NUM_HEADER_KEY) ? 'header-selected' : ''].filter(Boolean).join(' ')}
                      style={{ top: headerRowTops[0] ?? 0, left: 0, width: rowNumColWidth, minWidth: rowNumColWidth }}
                      title="Select all cells (right-click: hide the row numbers)"
                      onClick={() => selectLine(ROW_NUM_HEADER_KEY, 'all', false)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setRowNumberHeaderMenu({ top: e.clientY + window.scrollY, left: e.clientX + window.scrollX });
                      }}
                    >
                      #
                    </th>
                  )}
                  {row.map(({ column, colSpan, rowSpan, depth }: HeaderCell) => {
                    const headerKey = `header:${column.id}:${depth}`;
                    const isHeaderSelected = selectedSet.has(headerKey);
                    const resizerTargetId = resizerTargetByColumn.get(column.id);
                    const isLeaf = !column.subColumns?.length;
                    const canSort = isSortableColumn(column, isLeaf);
                    const leafIdsToHide = (isLeaf
                      ? (hiddenSet.has(column.id) ? [] : [column.id])
                      : getVisibleLeafColumns(column, hiddenSet).map((c) => c.id)
                    ).filter((id) => allLeafColumns.some((c) => c.id === id));
                    const selectedLeafIds = allLeafColumns
                      .filter((c) => selectedCols.has(c.id) && !hiddenSet.has(c.id))
                      .map((c) => c.id);
                    const allColsToHide = [...new Set([...leafIdsToHide, ...selectedLeafIds])];
                    const showMenu = leafIdsToHide.length > 0 || isLeaf;
                    const frozenLeft = isLeaf ? frozenLeftByColumn.get(column.id) : undefined;
                    const isSticky = frozenLeft !== undefined;
                    const headerFlagClassId = cellFlags[`header:${column.id}`];
                    const headerFlagClass = headerFlagClassId ? rowClasses.find((c) => c.id === headerFlagClassId) : undefined;
                    const headerFlagStyle: React.CSSProperties | undefined = headerFlagClass?.color
                      ? { background: `${headerFlagClass.color}1a`, boxShadow: `inset 3px 0 0 ${headerFlagClass.color}` }
                      : undefined;

                    return (
                      <th
                        key={headerKey}
                        colSpan={colSpan}
                        rowSpan={rowSpan}
                        data-key={headerKey}
                        aria-sort={canSort && sort.col === column.id ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                        draggable={isLeaf ? !column.isFrozen || column.leftOfTree : isSavedGroup(column.id)}
                        onDragStart={(e) => {
                          dragColRef.current = column.id;
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragOver={(e) => {
                          const from = dragColRef.current;
                          if (!from || from === column.id || (column.isFrozen && !column.leftOfTree && column.id !== FULL_NAME_COL_ID)) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (dropsIntoGroup(e, isLeaf)) {
                            setDragGroupTarget(column.id);
                            setDragOverCol(null);
                          } else {
                            setDragOverCol(column.id);
                            setDragGroupTarget(null);
                          }
                        }}
                        onDragLeave={() => {
                          setDragOverCol((prev) => prev === column.id ? null : prev);
                          setDragGroupTarget((prev) => prev === column.id ? null : prev);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = dragColRef.current;
                          dragColRef.current = null;
                          setDragOverCol(null);
                          setDragGroupTarget(null);
                          if (!from || from === column.id || (column.isFrozen && !column.leftOfTree && column.id !== FULL_NAME_COL_ID)) return;
                          if (!dropsIntoGroup(e, isLeaf)) {
                            if (leafIdsOf(from).includes(column.id)) return; // a group before a column inside it
                            reorderUndoably(`Move ${columnNames([from])}`, () => reorderColumns(leafIdsOf(from), column.id, allLeafColumns.map((c) => c.id)));
                            saveColumnPlaceBefore(from, column.id);
                          } else if (isSavedGroup(column.id)) {
                            moveColumnIntoGroup(from, column.id);
                          } else if (!isLeaf) {
                            toast.info(`Columns go only under a group column, and "${column.label || column.id}" is not one (Add column → Group makes one).`, { id: 'column-into-group' });
                          } else {
                            groupTwoColumns(from, column.id);
                          }
                        }}
                        onDragEnd={() => { dragColRef.current = null; setDragOverCol(null); setDragGroupTarget(null); }}
                        className={[
                          isHeaderSelected ? 'header-selected' : (isLeaf && selectedCols.has(column.id) ? 'col-highlight' : ''),
                          isSticky ? 'sticky-col' : '',
                          dragOverCol === column.id ? 'col-drag-over' : '',
                          dragGroupTarget === column.id ? 'col-drag-group' : '',
                          isLeaf && deletingCols.has(column.id) ? 'col-deleting-cell' : '',
                        ].filter(Boolean).join(' ') || undefined}
                        style={{
                          top: headerRowTops[rowIndex] ?? 0,
                          ...(isSticky ? { left: frozenLeft } : undefined),
                          ...headerFlagStyle,
                        }}
                        onClick={(e) => (isLeaf ? selectLine(headerKey, 'column', e.metaKey || e.ctrlKey, e.shiftKey) : selectKey(headerKey, e.metaKey || e.ctrlKey, e.shiftKey))}
                        onContextMenu={(e) => {
                          if (!showMenu) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setMenuAnchor({ top: e.clientY + window.scrollY, left: e.clientX + window.scrollX });
                          setOpenMenuColumn(column.id);
                        }}
                      >
                        <div className="column-group">
                          {!isLeaf && column.id in editingGroupLabel ? (
                            <input
                              className="group-label-editor"
                              autoFocus
                              value={editingGroupLabel[column.id] ?? column.label}
                              onChange={(e) => setEditingGroupLabel((prev) => ({ ...prev, [column.id]: e.target.value }))}
                              onBlur={() => {
                                const newLabel = editingGroupLabel[column.id];
                                if (newLabel !== undefined && newLabel.trim() && newLabel !== column.label) renameGroupColumn(column.id, newLabel.trim());
                                setEditingGroupLabel((prev) => { const { [column.id]: _, ...rest } = prev; return rest; });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') e.currentTarget.blur();
                                if (e.key === 'Escape') setEditingGroupLabel((prev) => { const { [column.id]: _, ...rest } = prev; return rest; });
                              }}
                              onClick={(e) => e.stopPropagation()}
                            />
                          ) : (
                            <span
                              className="col-label"
                              title={column.label}
                              onDoubleClick={!isLeaf && isSavedGroup(column.id) ? (e) => {
                                e.stopPropagation();
                                setEditingGroupLabel((prev) => ({ ...prev, [column.id]: column.label }));
                              } : undefined}
                            >
                              {column.label}
                              {isLeaf && hasColumnFilter(column, filters) && (
                                <span className="filter-indicator" title="This column filters the rows (see its menu, or below the table)">
                                  <Funnel size={12} role="img" aria-label="Filtered" />
                                </span>
                              )}
                              {isLeaf && ruleFailureCounts.has(column.id) && (
                                <ColumnRuleBadge
                                  rule={column.validation ?? legacyColumnRule(viewRules, column.id)}
                                  failures={ruleFailureCounts.get(column.id) ?? 0}
                                  onClick={onViewRuleChange && (() => setRuleEditor({ kind: 'attribute', targetId: column.id }))}
                                />
                              )}
                            </span>
                          )}
                          {canSort && sortLevelOf(sort, thenBy, column.id) > 0 && (
                            <button
                              type="button"
                              className="column-sort-button"
                              aria-label={column.label}
                              aria-describedby={`sort-description-${column.id}`}
                              title={sortButtonTitle(column)}
                              onClick={(event) => {
                                event.stopPropagation();
                                const level = thenBy.find((candidate) => candidate.col === column.id);
                                if (level) handleThenBy(column.id, level.dir === 'asc' ? 'desc' : 'asc');
                                else handleSort(column.id, sort.col === column.id && sort.dir === 'asc' ? 'desc' : 'asc');
                              }}
                            >
                              <span id={`sort-description-${column.id}`} className="sr-only">Sortable</span>
                              <SortIndicator level={sortLevelOf(sort, thenBy, column.id)} dir={sort.col === column.id ? sort.dir : thenBy.find((level) => level.col === column.id)?.dir} levels={thenBy.length + 1} />
                            </button>
                          )}
                          {showMenu && (
                            <span className="header-actions">
                              <button
                                type="button"
                                className="column-action-button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (openMenuColumn === column.id) {
                                    closeColumnMenu();
                                  } else {
                                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                    setMenuAnchor({ top: rect.bottom + window.scrollY + 6, left: rect.right + window.scrollX });
                                    setOpenMenuColumn(column.id);
                                  }
                                }}
                                aria-label={`Column actions for ${column.label}`}
                              >
                                ☰
                              </button>
                              {openMenuColumn === column.id && menuAnchor && (
                                <AccessScope access={access.ofTable}>
                                <ContextMenu
                                  kind="header"
                                  column={column}
                                  anchor={menuAnchor}
                                  mode={headerMenuMode}
                                  isLeaf={isLeaf}
                                  isGroup={isSavedGroup(column.id)}
                                  allColsToHide={allColsToHide}
                                  sort={sort}
                                  cellFlags={cellFlags}
                                  cellRemarks={cellRemarks}
                                  onFlagsChange={handleFlagsChange}
                                  onSaveRemark={saveRemark}
                                  draftText={draftText}
                                  setDraftText={setDraftText}
                                  onSetMode={setHeaderMenuMode}
                                  onSort={handleSort}
                                  thenBy={thenBy}
                                  onThenBy={isManualOrder ? undefined : handleThenBy}
                                  onRemoveSort={isManualOrder ? undefined : removeFromSort}
                                  filterSection={columnFilterSection(column, isLeaf)}
                                  onHide={hideColumns}
                                  onMoveToLeftEdge={(colIds) => { reorderUndoably(`Move ${columnNames(colIds)} to the left edge`, () => moveColumnsToLeftEdge(colIds, allLeafColumns.map((c) => c.id))); closeColumnMenu(); }}
                                  onAddColClick={(colId) => { setAddColGroupId(isSavedGroup(colId) ? colId : customColumns.find((cc) => cc.id === colId)?.parent_ids?.at(-1) ?? null); setAddColAfter(colId || null); closeColumnMenu(); }}
                                  onToggleFrozen={column.id === CLASSES_COL_ID || column.leftOfTree ? undefined : toggleColumnFrozen}
                                  onDeleteCol={deleteCustomColumn}
                                  onValidationRule={isLeaf && onViewRuleChange ? (colId) => {
                                    menuActionTakesFocusRef.current = true;
                                    setRuleEditor({ kind: 'attribute', targetId: colId });
                                    closeColumnMenu();
                                  } : undefined}
                                  hasColorRules={columnColors.has(column.id)}
                                  hasNumberFormat={numberFormats.has(column.id)}
                                  onColumnOption={isLeaf && onColumnOptionChange ? (key, colId) => {
                                    menuActionTakesFocusRef.current = true;
                                    setColumnOptionEditor({ key, columnId: colId });
                                    closeColumnMenu();
                                  } : undefined}
                                  onOpenColumnsSetup={isColumnsSetup ? undefined : onOpenColumnsSetup}
                                  onProperties={column.id === CLASSES_COL_ID ? undefined : (colId) => {
                                    const cc = customColumns.find((c) => c.id === colId) ?? customColByColumnId.get(colId);
                                    if (cc) { menuActionTakesFocusRef.current = true; setPropertiesCol(cc); }
                                    else {
                                      logger.info({ tableId, colId }, 'column properties: no stored column');
                                      toast.info(`“${column.label || colId}” is not a stored column, so it has no properties to edit.`);
                                    }
                                    closeColumnMenu();
                                  }}
                                  onShare={!isColumnsSetup && customColumns.some((saved) => saved.id === column.id) ? (colId) => {
                                    menuActionTakesFocusRef.current = true;
                                    setShareColumnId(colId);
                                  } : undefined}
                                  availableClasses={rowClasses}
                                  onClose={() => {
                                    closeColumnMenu();
                                    // An action that opened a dialog keeps its focus (the dialog's first field).
                                    if (menuActionTakesFocusRef.current) menuActionTakesFocusRef.current = false;
                                    else focusTableCell();
                                  }}
                                />
                                </AccessScope>
                              )}
                            </span>
                          )}
                        </div>
                        {resizerTargetId && (
                          <div
                            className="resizer"
                            onPointerDown={(e) => { e.stopPropagation(); handleResizerPointerDown(e, resizerTargetId); }}
                          />
                        )}
                      </th>
                    );
                  })}
                  {rowIndex === 0 && showAddColumn && (
                    <th
                      key="__add-col__"
                      rowSpan={headerRows.length}
                      data-key={ADD_COL_HEADER_KEY}
                      className={[
                        'add-col-th',
                        selectedSet.has(ADD_COL_HEADER_KEY)
                          ? 'header-selected'
                          : selectedCols.has(ADD_COL_VIRTUAL_ID) ? 'col-highlight' : '',
                      ].filter(Boolean).join(' ') || undefined}
                      style={{ top: headerRowTops[0] ?? 0 }}
                      title="Add column (right-click for more)"
                      onClick={(e) => selectKey(ADD_COL_HEADER_KEY, e.metaKey || e.ctrlKey, e.shiftKey)}
                      onContextMenu={openAddColumnMenuAt}
                    >
                      <button
                        type="button"
                        className="add-col-button"
                        title="Add column"
                        onClick={(e) => { e.stopPropagation(); openAddColumnDialog(); }}
                      >+</button>
                    </th>
                  )}
                </tr>
              ))}
            </thead>
            <tbody ref={tbodyRef} key={tbodyKey}>
              {treeRows.map((treeRow: TreeRow, rowIndex: number) => (
                <MemoRow key={treeRow.pathKey} deps={bodyRowDeps(treeRow, rowIndex)} render={() => renderBodyRow(treeRow, rowIndex)} />
              ))}
              <LeftOutRows
                answer={leftOutRows}
                filters={leftOutRows ? filtersInWords(leftOutRows.filters) : []}
                rowName={rowTitle}
                onShowAll={clearAllFilters}
                colSpan={visibleLeafColumns.length + (showRowNumbers ? 1 : 0) + (showAddColumn ? 1 : 0)}
              />
              {mayAddHere && (
                <tr
                  className="add-row-tr"
                  onDoubleClick={() => openAddNodeDialog()}
                >
                  {showRowNumbers && (
                    <td
                      className="add-row-td sticky-col row-num-td"
                      data-key={`add-row:${ROW_NUM_COL_ID}`}
                      style={{ left: 0 }}
                      onClick={(e) => selectKey(`add-row:${ROW_NUM_COL_ID}`, e.metaKey || e.ctrlKey)}
                    />
                  )}
                  {visibleLeafColumns.map((col, colIdx) => {
                    const addRowKey = `add-row:${col.id}`;
                    const isSelected = selectedSet.has(addRowKey);
                    return (
                      <td
                        key={col.id}
                        data-key={addRowKey}
                        className={[
                          'add-row-td',
                          isSelected
                            ? 'cell-selected'
                            : [
                                addRowIsSelected ? 'row-highlight' : '',
                                selectedCols.has(col.id) ? 'col-highlight' : '',
                              ].filter(Boolean).join(' '),
                          col.isFrozen ? 'sticky-col' : '',
                          col.id === CLASSES_COL_ID ? 'classes-col-td' : '',
                        ].filter(Boolean).join(' ')}
                        style={col.isFrozen ? { left: frozenLeftByColumn.get(col.id) ?? 0 } : undefined}
                        onClick={(e) => selectKey(addRowKey, e.metaKey || e.ctrlKey, e.shiftKey)}
                      >
                        {col.id === treeColumnId ? (isColumnsSetup ? '+ Add column' : '+ Add row') : ''}
                      </td>
                    );
                  })}
                  {showAddColumn && <td
                    data-key={`add-row:${ADD_COL_VIRTUAL_ID}`}
                    className={[
                      'add-row-td',
                      'add-col-td',
                      selectedSet.has(`add-row:${ADD_COL_VIRTUAL_ID}`)
                        ? 'cell-selected'
                        : [
                            addRowIsSelected ? 'row-highlight' : '',
                            selectedCols.has(ADD_COL_VIRTUAL_ID) ? 'col-highlight' : '',
                          ].filter(Boolean).join(' '),
                    ].filter(Boolean).join(' ')}
                    onClick={(e) => selectKey(`add-row:${ADD_COL_VIRTUAL_ID}`, e.metaKey || e.ctrlKey)}
                    onContextMenu={openAddColumnMenuAt}
                  />}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {rowDrag.activeRow && <div className="row-drag-chip">{rowTitle(rowDrag.activeRow.row)}</div>}
      </DragOverlay>
      </DndContext>
      </TagClickContext.Provider>
      <TableFooter
        classes={rowClasses}
        childClassIds={childClassIds}
        onChildClassIdsChange={access.may('admin') ? changeChildClassIds : undefined}
        classRules={isColumnsSetup || classRules.ownClasses.length === 0 ? undefined : (
          <ClassRulesSection classes={rowClasses} ownClasses={classRules.ownClasses} onChange={classRules.setAllowed} />
        )}
        inheritanceTreeView={inheritanceTreeView}
        onInheritanceTreeViewChange={tableId === CLASSES_TABLE_ID ? changeInheritanceTreeView : undefined}
        onOpenRecycleBin={deletion.openBin}
        onOpenHistory={() => openHistory()}
        onOpenExport={() => setExportOpen(true)}
        onOpenImport={isColumnsSetup || !access.may('edit') ? undefined : () => setImportOpen(true)}
        onOpenFindReplace={() => setFindReplaceOpen(true)}
        selectionSummary={selectionSummary}
        filterChips={<FilterChips filters={filterChips} onClear={(key) => setFilter(key, null)} onClearAll={clearAllFilters} />}
        doneFilter={doneFilter}
        onDoneFilterChange={setDoneFilter}
        total={total}
        page={page}
        totalPages={totalPages}
        paged={paged}
        onPageChange={setPage}
        perPage={perPage}
        onPerPageChange={(n) => { setPerPage(n); setPage(1); }}
        maxCellLines={maxCellLines}
        onMaxCellLinesChange={setMaxCellLines}
        hiddenRowCount={hiddenRowIds.size}
        hiddenColumnIds={hiddenColumns}
        leftOutSubclassColumns={customColumns.length - shownCustomColumns.length}
        onShowSubclassColumns={() => updateSetting('subclassColumns', true)}
        allLeafColumns={allLeafColumns}
        showRowNumbers={showRowNumbers}
        onShowRowNumbers={() => setRowNumbersShown(true)}
        showAddColumn={showAddColumn || !access.may('edit')}
        onShowAddColumn={() => setAddColumnShown(true)}
        onShowColumn={showColumn}
        onShowAll={showAllColumns}
        onHideAllExceptTree={canHideAllExceptTree ? hideAllExceptTree : undefined}
        onOpenColumnsSetup={isColumnsSetup ? undefined : onOpenColumnsSetup}
        mayEdit={access.may('edit')}
        onAiFill={() => setShowAiFill(true)}
        onAiFillClasses={() => setShowAiFillClasses(true)}
        jobs={jobs}
        jobActions={jobActions}
      />
      </>
      )}
      {cellMenu && (
        <AccessScope access={access.ofAll(cellMenu.targets.map((target) => target.rowId))}>
        <ContextMenu
          kind="cell"
          anchor={cellMenu.anchor}
          targets={cellMenu.targets}
          columnLabel={columnTitleOf}
          focusOnOpen={cellMenu.focusOnOpen}
          mode={cellMenuMode}
          draftText={draftText}
          cellFlags={cellFlags}
          cellRemarks={cellRemarks}
          onFlagsChange={handleFlagsChange}
          onSaveRemark={saveRemark}
          setDraftText={setDraftText}
          onSetMode={(mode) => (cellMenu.remarkOnly && mode === 'menu' ? closeCellMenu() : setCellMenuMode(mode))}
          onOpenTarget={
            tableId === TABLES_TABLE_ID
            && onRowClick
            && cellMenu.targets.length === 1
            && OPENABLE_TABLE_CELL_COLUMNS.has(cellMenu.targets[0].colId)
              ? openCellTarget
              : undefined
          }
          onHideCols={hideColumns}
          onHideRows={hideRows}
          onOpenRowAsTable={onOpenRowAsTable && cellMenu.targets.length === 1
            ? () => openRowAsTable(cellMenu.targets[0].rowId)
            : undefined}
          rowActions={[
            ...outlinerMenuActions(cellMenu.targets[0].rowId, cellMenu.anchor),
            ...(access.may('edit', [cellMenu.targets[0].rowId]) ? objectActions : []).map((action) => ({
              id: action.id,
              label: action.label,
              run: () => runObjectAction(action, cellMenu.targets[0].rowId),
            })),
            ...boardActions(cellMenu.targets[0].rowId),
            ...(cellMenu.targets.length === 1 && access.may('edit', [cellMenu.targets[0].rowId]) ? drawingActions(cellMenu.targets[0].rowId, cellMenu.targets[0].colId) : []),
            ...(cellMenu.targets.length === 1 && access.may('edit', [cellMenu.targets[0].rowId]) ? valueNoteActions(cellMenu.targets[0].rowId, cellMenu.targets[0].colId) : []),
          ]}
          endActions={!access.may('edit', [cellMenu.targets[0].rowId]) ? [] : [
            ...(conflictsIn(rows, { rowId: cellMenu.targets[0].rowId, columnId: cellMenu.targets[0].colId }).length > 0 ? [{
              id: 'cell-conflict',
              icon: Split,
              label: 'Choose between conflicting values…',
              run: () => { menuActionTakesFocusRef.current = true; openHistory(cellMenu.targets[0].rowId, cellMenu.targets[0].colId); },
            }] : []),
            {
              id: 'cell-history',
              icon: History,
              label: 'History of this cell…',
              run: () => { menuActionTakesFocusRef.current = true; openHistory(cellMenu.targets[0].rowId, cellMenu.targets[0].colId); },
            },
            {
              id: 'node-history',
              icon: History,
              label: 'History of this node…',
              run: () => { menuActionTakesFocusRef.current = true; openHistory(cellMenu.targets[0].rowId); },
            },
          ]}
          availableClasses={rowClasses}
          onShowProperties={() => { menuActionTakesFocusRef.current = true; setPropertiesRowId(cellMenu.targets[0].rowId); }}
          onClose={closeCellMenu}
        />
        </AccessScope>
      )}
      {rowNumberHeaderMenu && (
        <AnchoredMenu anchor={rowNumberHeaderMenu} className="row-object-menu" onClose={() => { setRowNumberHeaderMenu(null); focusTableCell(); }}>
          <button type="button" onClick={() => { setRowNumberHeaderMenu(null); setRowNumbersShown(false); }}>
            <MenuIcon icon={EyeOff} />Hide row numbers
          </button>
          {canHideAllExceptTree && <button type="button" onClick={hideAllExceptTree}><MenuIcon icon={ListTree} />Hide all columns except tree</button>}
          {!isColumnsSetup && onOpenColumnsSetup && (
            <button type="button" onClick={() => { setRowNumberHeaderMenu(null); onOpenColumnsSetup(); }}>
              <MenuIcon icon={Columns3} />Columns setup…
            </button>
          )}
        </AnchoredMenu>
      )}
      {addColumnMenu && (
        <AnchoredMenu anchor={addColumnMenu} className="row-object-menu" onClose={() => { setAddColumnMenu(null); focusTableCell(); }}>
          <button type="button" onClick={() => { setAddColumnMenu(null); openAddColumnDialog(); }}>
            <MenuIcon icon={Plus} />Add column…
          </button>
          <button type="button" onClick={() => { setAddColumnMenu(null); setAddColumnShown(false); focusTableCell(); }}>
            <MenuIcon icon={EyeOff} />Hide this column
          </button>
          {canHideAllExceptTree && <button type="button" onClick={hideAllExceptTree}><MenuIcon icon={ListTree} />Hide all columns except tree</button>}
          {!isColumnsSetup && onOpenColumnsSetup && (
            <button type="button" onClick={() => { setAddColumnMenu(null); onOpenColumnsSetup(); }}>
              <MenuIcon icon={Columns3} />Columns setup…
            </button>
          )}
        </AnchoredMenu>
      )}
      {rowMenu && (
        <AccessScope access={access.ofAll(rowMenu.rowIds ?? [rowMenu.rowId])}>
        <AnchoredMenu anchor={rowMenu.anchor} className="row-object-menu" searchable onClose={() => { setRowMenu(null); focusTableCell(); }}>
          {(rowMenu.rowIds?.length ?? 1) > 1 ? (
            <>
              <div className="row-object-menu-heading">{rowMenu.rowIds?.length} nodes</div>
              <IfMay level="edit">
              <button
                type="button"
                title={SHORTCUT_HINTS.toggleDone}
                onClick={() => { setRowMenu(null); toggleDone(rowMenu.rowIds ?? [rowMenu.rowId]); }}
              >
                <MenuIcon icon={CircleCheck} />{completion.doneLabel(rowMenu.rowIds ?? [rowMenu.rowId])}<MenuShortcut keys={SHORTCUT_HINTS.toggleDone} />
              </button>
              <button
                type="button"
                title="Delete (with everything under them; can be undone)"
                onClick={() => { setRowMenu(null); requestRowsDelete(rowMenu.rowIds ?? [rowMenu.rowId]); }}
              >
                <MenuIcon icon={X} />Delete {rowMenu.rowIds?.length} {isTableItem(rowMenu.rowId) ? 'tables' : 'nodes'}
              </button>
              <button
                type="button"
                title={SHORTCUT_HINTS.moveInto}
                onClick={() => { setRowMenu(null); openMoveRows(rowMenu.rowIds ?? [rowMenu.rowId], rowMenu.anchor); }}
              >
                <MenuIcon icon={FolderInput} />Move {rowMenu.rowIds?.length} nodes into…<MenuShortcut keys={SHORTCUT_HINTS.moveInto} />
              </button>
              </IfMay>
              {nodeRemarkButtons(rowMenu.rowIds ?? [rowMenu.rowId], rowMenu.anchor)}
              <button
                type="button"
                title={SHORTCUT_HINTS.share}
                onClick={() => { setRowMenu(null); setShareRowIds(rowMenu.rowIds ?? [rowMenu.rowId]); }}
              >
                <MenuIcon icon={Share2} />Share {rowMenu.rowIds?.length} nodes…<MenuShortcut keys={SHORTCUT_HINTS.share} />
              </button>
            </>
          ) : (
            <>
          {tableId === TABLES_TABLE_ID && onRowClick && (
            <button type="button" title="Open this table" onClick={() => { setRowMenu(null); onRowClick(rowMenu.rowId); }}>
              <MenuIcon icon={ArrowRight} />Open
            </button>
          )}
          {onOpenRowAsTable && (
            <button type="button" onClick={() => { setRowMenu(null); openRowAsTable(rowMenu.rowId); }}>
              <MenuIcon icon={Table2} />Open as table
            </button>
          )}
          {onOpenClass && rowClassBadges(rows.find((candidate) => String(candidate['id'] ?? '') === rowMenu.rowId) ?? {}).map((badge) => (
            <button
              key={`open-class:${badge.id}`}
              type="button"
              data-rare="true"
              title={`Open the table of ${badge.name} nodes`}
              onClick={() => { setRowMenu(null); onOpenClass(badge.id, badge.name); }}
            >
              <MenuIcon icon={Shapes} />Open class {badge.icon ? `${badge.icon} ` : ''}“{badge.name}”
            </button>
          ))}
          {(access.may('edit', [rowMenu.rowId]) ? objectActions : []).map((action) => (
            <button key={action.id} type="button" onClick={() => { setRowMenu(null); runObjectAction(action, rowMenu.rowId); }}>
              <MenuIcon icon={Zap} />{action.label}
            </button>
          ))}
          <button
            type="button"
            title={SHORTCUT_HINTS.zoomIn}
            onClick={() => { setRowMenu(null); zoomIntoRow(rowMenu.rowId); }}
          >
            <MenuIcon icon={ZoomIn} />Zoom in (show only this node)<MenuShortcut keys={SHORTCUT_HINTS.zoomIn} />
          </button>
          <IfMay level="edit">
          <button
            type="button"
            data-rare="true"
            title={SHORTCUT_HINTS.toggleTimer}
            onClick={() => { setRowMenu(null); toggleTimer(rowMenu.rowId); }}
          >
            <MenuIcon icon={Timer} />{timeTracking.menuLabel(rowMenu.rowId)}<MenuShortcut keys={SHORTCUT_HINTS.toggleTimer} />
          </button>
          <button
            type="button"
            title={SHORTCUT_HINTS.toggleDone}
            onClick={() => { setRowMenu(null); toggleDone(rowWithSelection(rowMenu.rowId)); }}
          >
            <MenuIcon icon={CircleCheck} />{completion.doneLabel(rowWithSelection(rowMenu.rowId))}<MenuShortcut keys={SHORTCUT_HINTS.toggleDone} />
          </button>
          <button
            type="button"
            title={SHORTCUT_HINTS.addChild}
            onClick={() => openAddChildDialog(rowMenu.rowId)}
          >
            <MenuIcon icon={CornerDownRight} />Add child<MenuShortcut keys={SHORTCUT_HINTS.addChild} />
          </button>
          {/* A node above the view (opened from the breadcrumb) has no siblings here to move among. */}
          {treeRows.some((treeRow) => treeRow.rowId === rowMenu.rowId) && (
            <>
              <button type="button" data-rare="true" title={SHORTCUT_HINTS.moveUp} onClick={() => { setRowMenu(null); moveRowBy(rowMenu.rowId, -1); }}>
                <MenuIcon icon={ArrowUp} />Move up<MenuShortcut keys={SHORTCUT_HINTS.moveUp} />
              </button>
              <button type="button" data-rare="true" title={SHORTCUT_HINTS.moveDown} onClick={() => { setRowMenu(null); moveRowBy(rowMenu.rowId, 1); }}>
                <MenuIcon icon={ArrowDown} />Move down<MenuShortcut keys={SHORTCUT_HINTS.moveDown} />
              </button>
            </>
          )}
          <button
            type="button"
            title={SHORTCUT_HINTS.moveInto}
            onClick={() => { setRowMenu(null); openMoveRows(rowWithSelection(rowMenu.rowId), rowMenu.anchor); }}
          >
            <MenuIcon icon={FolderInput} />Move into…<MenuShortcut keys={SHORTCUT_HINTS.moveInto} />
          </button>
          <button
            type="button"
            data-rare="true"
            title={SHORTCUT_HINTS.addExistingChild}
            onClick={() => { setRowMenu(null); openMoveRows([rowMenu.rowId], rowMenu.anchor, 'add-child'); }}
          >
            <MenuIcon icon={ListPlus} />Add existing node as child…<MenuShortcut keys={SHORTCUT_HINTS.addExistingChild} />
          </button>
          </IfMay>
          <button
            type="button"
            title={SHORTCUT_HINTS.share}
            onClick={() => { setRowMenu(null); setShareRowIds(rowWithSelection(rowMenu.rowId)); }}
          >
            <MenuIcon icon={Share2} />Share…<MenuShortcut keys={SHORTCUT_HINTS.share} />
          </button>
          <IfMay level="edit">
          <button type="button" data-rare="true" onClick={() => { setRowMenu(null); openHistory(rowMenu.rowId); }}>
            <MenuIcon icon={History} />History…<MenuShortcut keys={commandHint('history')} />
          </button>
          </IfMay>
          <button type="button" onClick={() => { setRowMenu(null); void copyLink(sharedLink(tableId, [rowMenu.rowId], window.location)); focusTableCell(); }}>
            <MenuIcon icon={Link2} />Copy link<MenuShortcut keys={commandHint('copyLink')} />
          </button>
          <button
            type="button"
            data-rare="true"
            onClick={() => { setRowMenu(null); togglePinned(rowMenu.rowId); }}
          >
            <MenuIcon icon={Pin} />{pinLabel(rowMenu.rowId)}<MenuShortcut keys={commandHint('pin')} />
          </button>
          <IfMay level="edit">
          <button
            type="button"
            title={`Duplicate, right below (${SHORTCUT_HINTS.duplicate})`}
            onClick={() => { setRowMenu(null); menuActionTakesFocusRef.current = true; duplicateNodes(rowWithSelection(rowMenu.rowId)); }}
          >
            <MenuIcon icon={CopyPlus} />Duplicate<MenuShortcut keys={SHORTCUT_HINTS.duplicate} />
          </button>
          </IfMay>
          <button
            type="button"
            title={SHORTCUT_HINTS.copy}
            onClick={() => { setRowMenu(null); copyNodes(rowWithSelection(rowMenu.rowId), 'copy'); }}
          >
            <MenuIcon icon={Copy} />Copy<MenuShortcut keys={SHORTCUT_HINTS.copy} />
          </button>
          <IfMay level="edit">
          <button
            type="button"
            title={SHORTCUT_HINTS.cut}
            onClick={() => { setRowMenu(null); copyNodes(rowWithSelection(rowMenu.rowId), 'cut'); }}
          >
            <MenuIcon icon={Scissors} />Cut<MenuShortcut keys={SHORTCUT_HINTS.cut} />
          </button>
          {pasteLabel && (
            <button
              type="button"
              title={SHORTCUT_HINTS.pasteInside}
              onClick={() => { setRowMenu(null); pasteInsideChecked(rowMenu.rowId); }}
            >
              <MenuIcon icon={ClipboardPaste} />{pasteLabel}<MenuShortcut keys={SHORTCUT_HINTS.pasteInside} />
            </button>
          )}
          </IfMay>
          {access.may(access.toDelete, [rowMenu.rowId]) && (
          <button
            type="button"
            title="Delete (with everything under it; can be undone)"
            onClick={() => {
              setRowMenu(null);
              if (!isTableItem(rowMenu.rowId) || !onDeleteTable) requestRowsDelete(rowWithSelection(rowMenu.rowId));
              else if (onDeleteTable(rowMenu.rowId)) removeLocalRow(rowMenu.rowId);
            }}
          >
            <MenuIcon icon={X} />{isTableItem(rowMenu.rowId) ? 'Delete table' : 'Delete node'}
          </button>
          )}
          <div className="menu-divider" />
          {onViewRuleChange && access.may('edit') && (
            <button type="button" data-rare={nodeHasRule(viewRules, rowMenu.rowId) ? undefined : 'true'} onClick={() => { setRowMenu(null); setRuleEditor({ kind: 'node', targetId: rowMenu.rowId }); }}>
              <MenuIcon icon={ShieldCheck} />{nodeRuleLabel(viewRules, rowMenu.rowId)}
            </button>
          )}
          {nodeRemarkButtons([rowMenu.rowId], rowMenu.anchor)}
          <button type="button" onClick={() => { setRowMenu(null); setPropertiesRowId(rowMenu.rowId); }}>
            <MenuIcon icon={Info} />Properties<MenuShortcut keys={commandHint('properties')} />
          </button>
            </>
          )}
        </AnchoredMenu>
        </AccessScope>
      )}
      {addColAfter !== null && (
        <AddColumnDialog
          afterColId={addColAfter}
          initialName={addColInitialName}
          existingNames={isColumnsSetup ? new Set(targetColumnChoices.map((choice) => choice.id)) : existingColNames}
          existingColumns={isColumnsSetup ? targetCustomColsRef.current : customColumns}
          groupChoices={newColumnGroupChoices()}
          initialGroupId={addColGroupId}
          tables={referenceTargetTables}
          currentTableId={columnsSetupForTableId ?? tableId}
          classes={treePickerItems}
          formulaFields={isColumnsSetup ? targetColumnChoices : formulaFields}
          ownerChoices={columnOwnerChoices}
          onConfirm={isColumnsSetup ? addTargetColumn : handleDialogConfirm}
          onClose={() => { setAddColAfter(null); setAddColInitialName(''); }}
        />
      )}
      {pendingSetupDelete && (
        <ColumnDeleteConfirmDialog
          columnLabel={pendingSetupDelete.labels.join(', ')}
          columnCount={pendingSetupDelete.ids.length}
          onConfirm={confirmSetupDelete}
          onCancel={() => setPendingSetupDelete(null)}
        />
      )}
      {pendingDeleteCol && (
        <ColumnDeleteConfirmDialog
          columnLabel={pendingDeleteCol.label}
          valuesCount={pendingDeleteCol.values}
          notesCount={pendingDeleteCol.notes}
          commentsCount={pendingDeleteCol.comments}
          flagsCount={pendingDeleteCol.flags}
          onConfirm={confirmDeleteCustomColumn}
          onCancel={() => setPendingDeleteCol(null)}
        />
      )}
      {historyView && (
        <HistoryDialog
          scope={historyView.scope}
          subject={historyView.subject}
          columnTitle={columnTitle}
          badgesFor={classIdsBadges}
          localNode={findNode}
          conflictChooser={(entries) => (
            <ConflictChooser
              conflicts={isColumnsSetup ? [] : conflictsIn(rows, historyView.scope)}
              cellName={conflictCellName}
              renderValue={renderConflictValue}
              entries={entries}
              onChoose={settleConflict}
            />
          )}
          onClose={() => { setHistoryView(null); focusTableCell(); }}
        />
      )}
      {deletion.bin && (
        <RecycleBinDialog
          deletedRows={deletion.bin.rows}
          error={deletion.bin.error}
          onRestore={deletion.restoreFromBin}
          badgesOf={rowClassBadges}
          onClose={() => { deletion.closeBin(); focusTableCell(); }}
        />
      )}
      {deletion.pending && (
        <RowDeleteConfirmDialog
          heading={deletion.pending.rootIds.length === 1
            ? `Delete ${isTableItem(deletion.pending.rootIds[0]) ? 'Table' : tableId === CLASSES_TABLE_ID ? 'class' : 'node'}?`
            : `Delete ${deletion.pending.rootIds.length} ${deletion.pending.rootIds.every(isTableItem) ? 'tables' : tableId === CLASSES_TABLE_ID ? 'classes' : 'nodes'}?`}
          busy={!deletion.pending.deleteIds}
          onConfirm={() => { deletion.confirm(); focusTableCell(); }}
          onCancel={() => { deletion.cancel(); focusTableCell(); }}
        >
          <DeletionSummary pending={deletion.pending} label={deletion.nodesLabel(deletion.pending.titles)}>
            {deletedNodeValues && <DeletedNodeAttributes {...deletedNodeValues} />}
            {tableId === CLASSES_TABLE_ID && (
              <ClassInstancesSummary
                api={api}
                classes={deletion.pending.rootIds.map((id, index) => ({ id, title: deletion.pending!.titles[index] ?? id }))}
                badgesOf={rowClassBadges}
              />
            )}
          </DeletionSummary>
        </RowDeleteConfirmDialog>
      )}
      {showAddRowDialog && (
        <AddRowDialog
          parentRows={addRowParentRows}
          api={api}
          tableId={tableId}
          onConfirm={(payload) => {
            // Nodes made in an attribute's picker exist before the new node refers to them.
            payload.newReferencedItems?.forEach(({ refTableId, item }) => createReferencedRow(refTableId, item));
            const relation = handleAddRowConfirm(payload);
            if (payload.goToLocationAfterCreating !== false) {
              outliner.focusAfterRender(payload.id, relation?.parentIds[0] ?? zoomRowId ?? null, FULL_NAME_COL_ID);
            }
          }}
          parentChoices={addRowChoosesParent ? viewRootParentChoices : undefined}
          classChoices={tableId === TABLES_TABLE_ID ? undefined : treePickerItems}
          defaultClassIds={newNodeClassIds}
          whyNotUnder={(parentIds, title, classIds) => parentIds.reduce<string | null>(
            (reason, id) => reason ?? nesting.whyNotUnder(rows.find((row) => String(row['id'] ?? '') === id), [nodeToBe(title, classIds)]), null,
          )}
          attributesFor={isColumnsSetup ? undefined : newNodeAttributesFor}
          referencePicker={referencePickerSetup}
          badgesOf={rowClassBadges}
          initialName={addRowInitialName}
          onClose={() => { closeAddRowDialog(); focusTableCell(); }}
        />
      )}
      {nodeProperties && (
        <NodePropertiesDialog
          {...nodeProperties}
          onClose={() => { setPropertiesRowId(null); focusTableCell(); }}
          onOpenNode={(rowId) => setPropertiesRowId(rowId)}
          onOpenClass={onOpenClass && ((badge) => { setPropertiesRowId(null); onOpenClass(badge.id, badge.name); })}
          onEditClasses={tableId === TABLES_TABLE_ID || isColumnsSetup || !access.may('edit', [String(nodeProperties.row['id'] ?? '')]) ? undefined : (anchor) => setClassEditorState({ rowId: String(nodeProperties.row['id'] ?? ''), anchor })}
          childPopoverOpen={Boolean(classEditorState)}
        />
      )}
      {timeTracking.running && <TimerChip timer={timeTracking.running} onStop={timeTracking.stop} />}
      {!showAddRowDialog && addColAfter === null && (
        <AddNodeButton
          onClick={() => openAddNodeDialog()}
          label={isColumnsSetup ? 'Add column' : `Add node under ${viewRootParentChoices[0]?.label ?? 'top level'}`}
        />
      )}
      {outliner.toolbar.visible && !showAddRowDialog && (
        <OutlinerToolbar
          enabled={outliner.toolbar.enabled}
          editing={outliner.toolbar.editing}
          completionLabel={completion.doneLabel(selectedTreeRowIds())}
          onAction={outliner.toolbar.onAction}
        />
      )}
      {ruleEditor && onViewRuleChange && (
        <ValidationRuleDialog
          targetLabel={ruleEditor.kind === 'attribute'
            ? `attribute "${allLeafColumns.find((col) => col.id === ruleEditor.targetId)?.label ?? ruleEditor.targetId}"`
            : `row "${ruleRowTitle(ruleEditor.targetId)}"`}
          reaches={ruleReaches}
          samplesFor={(scope) => cellRules.samplesFor(scope, ruleEditor.targetId)}
          onSave={(scope, rule) => {
            const targetId = ruleEditor.targetId;
            // The attribute's rule is a setting of the attribute (every view); the others are rules of this view.
            // A node's own and subtree rules are one place: saving one takes the other out. Attribute and
            // all-cells rules stand beside each other.
            const ruleOf = (reachScope: typeof scope) => (reachScope === 'attribute'
              ? allLeafColumns.find((col) => col.id === targetId)?.validation ?? (legacyColumnRule(viewRules, targetId) || null)
              : viewRule(viewRules, reachScope, reachScope === 'all' ? 'all' : targetId) || null);
            const before = ruleReaches.map((reach) => ({ scope: reach.scope, rule: ruleOf(reach.scope) }));
            const exclusive = ruleEditor.kind === 'node';
            const after = ruleReaches.map((reach) => ({
              scope: reach.scope,
              rule: reach.scope === scope ? rule : exclusive ? null : ruleOf(reach.scope),
            }));
            const apply = (rules: typeof after) => rules.forEach((entry, index) => {
              if (entry.rule === before[index].rule && rules === after) return;
              if (entry.scope === 'attribute') {
                setCustomColumns((columns) => columns.map((cc) => (cc.id === targetId ? withColumnSetting(cc, 'validation', entry.rule) : cc)));
                api?.setColumnSetting(targetId, 'validation', entry.rule, tableId).catch((err: unknown) => {
                  logger.error({ err, targetId }, 'queueing the attribute validation rule failed');
                  showProblem('Could not save the validation rule', err);
                });
                // The legacy per-view rule of this column is replaced by the attribute's own.
                if (legacyColumnRule(viewRules, targetId)) onViewRuleChangeRef.current?.('legacy', targetId, null);
              } else {
                onViewRuleChangeRef.current?.(entry.scope, entry.scope === 'all' ? 'all' : targetId, entry.rule);
              }
            });
            apply(after);
            undoHistory.push({
              label: `${rule ? 'Set' : 'Remove'} a validation rule`,
              undo: () => apply(before),
              redo: () => apply(after),
            });
          }}
          onClose={() => { setRuleEditor(null); focusTableCell(); }}
        />
      )}
      {columnOptionEditor && onColumnOptionChange && (
        <ColumnOptionDialog
          editor={columnOptionEditor}
          columnTitle={columnTitleOf(columnOptionEditor.columnId)}
          columnColors={columnColors}
          numberFormats={numberFormats}
          samples={cellRules.samplesFor('attribute', columnOptionEditor.columnId)}
          onChange={(key, columnId, text) => onColumnOptionChangeRef.current?.(key, columnId, text)}
          undoHistory={undoHistory}
          onClose={() => { setColumnOptionEditor(null); focusTableCell(); }}
        />
      )}
      {itemAttributes.question && (
        <AddAttributeToClassDialog
          itemName={rowTitle(rows.find((row) => String(row['id'] ?? '') === itemAttributes.question?.rowId) ?? {})}
          columnName={columnTitleOf(itemAttributes.question.columnId)}
          classes={classIdsBadges(itemAttributes.question.classIds)}
          onChoose={addAskedAttribute}
          onClose={itemAttributes.closeQuestion}
        />
      )}
      {propertiesCol && (
        <ColumnPropertiesDialog
          column={propertiesCol}
          formulaFields={isColumnsSetup ? targetColumnChoices : formulaFields}
          classes={treePickerItems}
          onSave={access.may('edit') ? saveColumnProperties : undefined}
          onClose={() => setPropertiesCol(null)}
        />
      )}
      {showAiFill && (
        <AiFillDialog scope={aiFill.scopeText} place={aiFill.place} whyNoRows={aiFill.whyNoRows} start={aiFill.start} onClose={() => { setShowAiFill(false); wrapperRef.current?.focus({ preventScroll: true }); }} />
      )}
      {showAiFillClasses && (
        <AiFillClassesDialog
          tableId={tableId}
          jobActions={jobActions}
          onClose={() => setShowAiFillClasses(false)}
          sort={sortParam(sort, customColumns, thenBy)}
        />
      )}
      {classEditorState && (
        <RowClassEditor
          tableId={tableId}
          availableItems={treePickerItems}
          selectedClassIds={rowClassIds(rows.find((row) => String(row['id'] ?? '') === classEditorState.rowId))}
          anchor={classEditorState.anchor}
          onConfirm={(selectedIds, newClasses) =>
            handleClassEditorConfirm(classEditorState.rowId, selectedIds, newClasses)
          }
          onClose={() => setClassEditorState(null)}
        />
      )}
      {slideshow && slideshowView && (
        <Slideshow
          tableId={tableId}
          slides={slideshowView.slides}
          startId={slideshow.startId}
          nameColumn={slideshowView.nameColumn}
          fields={visibleLeafColumns.filter((column) => !NOT_TOTALLED_COLUMNS.has(column.id) && !column.matrix)}
          renderValue={renderCellValue}
          badgesOf={rowClassBadges}
          hasValue={(row, column) => !isEmptyValue(rowVal(row, column.id, column.sourcePath))}
          editsAsText={editsAsTextInSlide}
          editTextOf={(row, column) => formulaOfCell(row, column.id) ?? cellEditText(column, rowVal(row, column.id, column.sourcePath))}
          saveText={saveSlideText}
          onShow={slideshowAddress.shown}
          onClose={closeSlideshow}
        />
      )}
      {importOpen && (
        <ImportDialog
          tableId={tableId}
          placeLabel={zoomedNode ? `inside “${rowTitle(zoomedNode)}”` : 'after the last node at the top level'}
          columns={importColumnChoices}
          check={fileImport.check}
          onImport={fileImport.run}
          onClose={() => { setImportOpen(false); wrapperRef.current?.focus({ preventScroll: true }); }}
        />
      )}
      {exportOpen && (
        <ExportDialog
          open
          onOpenChange={(open) => { setExportOpen(open); if (!open) wrapperRef.current?.focus({ preventScroll: true }); }}
          tableTitle={viewTitle ?? tableId}
          zoomName={zoomRowId && zoomPath[0] ? rowTitle(zoomPath[0]) : undefined}
          leftOut={[
            hiddenColumns.length > 0 ? `${hiddenColumns.length} hidden column${hiddenColumns.length === 1 ? '' : 's'}` : '',
            hiddenRowIds.size > 0 ? `${hiddenRowIds.size} hidden row${hiddenRowIds.size === 1 ? '' : 's'}` : '',
          ].filter(Boolean).join(' and ')}
          prepare={prepareExport}
        />
      )}
      {findReplaceOpen && (
        <FindReplaceDialog
          open
          onOpenChange={(open) => { setFindReplaceOpen(open); if (!open) wrapperRef.current?.focus({ preventScroll: true }); }}
          hasSelection={(selectedCellBlock()?.rowIndexes.length ?? 0) * (selectedCellBlock()?.columns.length ?? 0) > 1}
          summarize={findReplace.summarize}
          onFindNext={findReplace.findNext}
          onReplace={findReplace.replaceCurrent}
          onReplaceAll={findReplace.replaceAll}
        />
      )}
      <ShortcutsHelpDialog
        open={shortcutsHelpOpen}
        onOpenChange={(open) => { setShortcutsHelpOpen(open); if (!open) wrapperRef.current?.focus({ preventScroll: true }); }}
      />
      {shareRowIds && api && (
        <ShareDialog
          api={api}
          tableId={tableId}
          rowIds={shareRowIds}
          subject={shareSubject(shareRowIds)}
          onClose={() => { setShareRowIds(null); wrapperRef.current?.focus({ preventScroll: true }); }}
        />
      )}
      {shareColumnId && api && (
        <ShareDialog
          api={api}
          tableId={tableId}
          grantTableId={COLUMNS_SCOPE}
          rowIds={[shareColumnId]}
          subject={`column “${columnTitle(shareColumnId)}”`}
          onClose={() => { setShareColumnId(null); wrapperRef.current?.focus({ preventScroll: true }); }}
        />
      )}
      {moveRowState && (() => {
        const { purpose, rowIds, allRows } = moveRowState;
        const close = () => { setMoveRowState(null); wrapperRef.current?.focus({ preventScroll: true }); };
        if (purpose === 'add-child') {
          // Any node may go under this one, except this one and those above it (it would be inside itself).
          const parentId = rowIds[0];
          const parent = allRows?.find((row) => String(row['id'] ?? '') === parentId);
          const disabled = new Map<string, string>(allRows ? [
            ...[parentId, ...ancestorIds(allRows, [parentId])].map((id): [string, string] => [id, 'It would be inside itself']),
            ...allRows.flatMap((row): [string, string][] => { const reason = nesting.whyNotUnder(parent, [row]); return reason ? [[String(row['id'] ?? ''), reason]] : []; }),
            ...(parent ? childIdsOf(parent) : []).map((id): [string, string] => [id, 'Already a child here']),
          ] : []);
          return (
            <ItemPicker
              single
              title={parent ? `Add under "${truncateText(rowTitle(parent), 30)}"…` : 'Add existing node as child…'}
              loading={!allRows}
              items={allRows ? nodePickerItems(allRows, new Set(), disabled) : []}
              selectedIds={[]}
              anchor={moveRowState.anchor}
              onConfirm={([childId]) => {
                if (childId && allRows) addExistingChild(parentId, childId, allRows);
                close();
              }}
              onClose={close}
            />
          );
        }
        const excluded = new Set(allRows ? rowIds.flatMap((rowId) => [rowId, ...descendantIds(allRows, rowId)]) : []);
        const shownMoving = rowIds.slice(0, MOVING_NAMES_SHOWN);
        const movingRowById = new Map((allRows ?? rows).map((row) => [String(row['id'] ?? ''), row]));
        const moving = rowIds.map((rowId) => movingRowById.get(rowId)).filter((row): row is DataRow => row !== undefined);
        const notThere = new Map((allRows ?? []).flatMap((row): [string, string][] => {
          const reason = nesting.whyNotUnder(row, arrivingUnder(row, moving));
          return reason ? [[String(row['id'] ?? ''), reason]] : [];
        }));
        return (
          <ItemPicker
            single
            title={rowIds.length === 1 ? 'Move into…' : `Move ${rowIds.length} nodes into…`}
            subject={(
              <ul aria-label="Moving">
                {shownMoving.map((rowId) => {
                  const row = movingRowById.get(rowId);
                  return (
                    <li key={rowId}>
                      {row ? <NodeLabel title={rowTitle(row)} richTitle={rowRichTitle(row)} badges={rowClassBadges(row)} /> : '(not loaded)'}
                    </li>
                  );
                })}
                {rowIds.length > shownMoving.length && <li>and {rowIds.length - shownMoving.length} more</li>}
              </ul>
            )}
            loading={!allRows}
            items={allRows ? [{ id: MOVE_TO_TOP_LEVEL, label: '⤒ Top level' }, ...nodePickerItems(allRows, excluded, notThere)] : []}
            selectedIds={[]}
            anchor={moveRowState.anchor}
            options={(
              <label className="item-picker-option">
                <input
                  type="checkbox"
                  checked={goToMovedNode}
                  onChange={(e) => { setGoToMovedNode(e.target.checked); localStore.setGoToMovedNode(e.target.checked); }}
                />
                Go to {rowIds.length === 1 ? 'its' : 'their'} new place
              </label>
            )}
            onConfirm={([targetId]) => {
              close();
              if (!targetId || !allRows) return;
              const newParentId = targetId === MOVE_TO_TOP_LEVEL ? null : targetId;
              if (!moveRowsInto(rowIds, newParentId, allRows)) return;
              const goThere = () => goToNodeUnder(rowIds[0], newParentId);
              if (goToMovedNode) { goThere(); return; }
              const target = newParentId ? allRows.find((row) => String(row['id'] ?? '') === newParentId) : undefined;
              const place = target ? `“${truncateText(rowTitle(target), 40)}”` : 'the top level';
              toast.success(`Moved into ${place}`, { action: { label: 'Go there', onClick: goThere } });
            }}
            onClose={close}
          />
        );
      })()}
      {referenceFilter && (() => {
        const col = allLeafColumns.find((candidate) => candidate.id === referenceFilter.colId);
        if (!col || !isReferenceColumn(col)) return null;
        const close = () => { setReferenceFilter(null); wrapperRef.current?.focus({ preventScroll: true }); };
        return (
          <ItemPicker
            title={`Rows whose ${col.label} is…`}
            items={referencePickerItems(col)}
            selectedIds={(filters[col.id] ?? '').split(',').filter(Boolean)}
            anchor={referenceFilter.anchor}
            onConfirm={(pickedIds) => {
              setFilter(col.id, pickedIds.join(',') || null);
              close();
            }}
            onClose={close}
          />
        );
      })()}
      {referenceEditor && (() => {
        const col = allLeafColumns.find((candidate) => candidate.id === referenceEditor.colId);
        if (!col || !isReferenceColumn(col)) return null;
        const row = rows.find((candidate) => String(candidate['id'] ?? '') === referenceEditor.rowId);
        const setup = referencePickerSetup(col);
        const multiple = !setup.single;
        const close = () => { setReferenceEditor(null); wrapperRef.current?.focus({ preventScroll: true }); };
        return (
          <ItemPicker
            {...setup}
            selectedIds={row ? referenceIds(rowVal(row, col.id, col.sourcePath)) : []}
            anchor={referenceEditor.anchor}
            onConfirm={(pickedIds, newItems) => {
              // Made before the cell refers to them; those made and then unticked are not.
              newItems.filter((item) => pickedIds.includes(item.id)).forEach((item) => createReferencedRow(col.refTableId, item));
              const value = multiple ? pickedIds : pickedIds[0];
              saveCellValue(referenceEditor.rowIndex, referenceEditor.rowId, col.id, pickedIds.length > 0 ? value : null);
              close();
            }}
            onClose={close}
          />
        );
      })()}
    </>
  );
}

/** The caret is on the first / last line of the text being edited (an empty text has one line). */
function caretOnEdgeLine(editor: HTMLElement, edge: 'first' | 'last'): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return false;
  const caret = selection.getRangeAt(0).getClientRects()[0];
  const end = document.createRange();
  end.selectNodeContents(editor);
  end.collapse(edge === 'first');
  const edgeRect = end.getClientRects()[0];
  if (!caret || !edgeRect) return true;
  const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 20;
  return edge === 'first' ? Math.abs(caret.top - edgeRect.top) < lineHeight / 2 : Math.abs(caret.bottom - edgeRect.bottom) < lineHeight / 2;
}

/** A command's shortcut, shown at the right edge of a menu item. */
function MenuShortcut({ keys }: { keys: string }) {
  return <span className="menu-shortcut">{keys}</span>;
}

/** What a node deletion removes, in words (saying so when nothing is under it), and that it can be undone. */
function DeletionSummary({ pending, label, children }: { pending: PendingDeletion; label: string; children?: React.ReactNode }) {
  const under = pending.deleteIds ? pending.deleteIds.length - pending.rootIds.length : null;
  const it = pending.rootIds.length === 1 ? 'it' : 'them';
  return (
    <>
      <p>
        {under === null
          ? <>Counting the nodes under {label}…</>
          : under > 0
            ? <><strong>{label}</strong> and the {under} node{under === 1 ? '' : 's'} under {it} will be deleted.</>
            : <><strong>{label}</strong> will be deleted (no child nodes).</>}
      </p>
      {pending.titles.length > 1 && (
        <p className="dialog-context">
          {pending.titles.slice(0, 5).map((title) => `"${title}"`).join(', ')}{pending.titles.length > 5 ? ', …' : ''}
        </p>
      )}
      {children}
      <p className="dialog-context">You can undo this: Undo in the message that follows, or Ctrl+Z.</p>
    </>
  );
}

