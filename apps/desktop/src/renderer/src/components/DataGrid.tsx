import { UiLabel, AppMessage } from './LocalizedText';
import { MaterialIcon } from './MaterialIcon';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  cellToText,
  csvRows,
  isBinaryCell,
  toCsv,
  toHtmlTable,
  toJsonRows,
  toMarkdownTable,
  toTsv,
  type Cell,
  type FilterOp,
  type ResultColumn,
  type Sort,
} from '@earthql/core';
import { ContextMenuIcon, ContextMenuItem } from './ContextMenuItem';
import { ContextSubmenu } from './ContextSubmenu';
import { Modal, plural } from './common';
import { TextEditor } from './TextEditor';
import { useShortcuts } from './Shortcut';
import { GRID_COPY_FORMATS, effectiveAccelerator, matchesAccelerator } from '../../../shared/keybindings';
import { copyGridRows, gridRowsFromText, writeClipboardHtml, type GridRowsClipboard } from '../grid-clipboard';
import { useApp } from '../store';
import { addColumnSuggestion } from '../column-suggestions';

const ROW_H = 26;

function GridChevron({ direction }: { direction: 'up' | 'down' }) {
  return <MaterialIcon name={direction === 'up' ? 'chevronUp' : 'chevron'} size={12} />;
}

function GridArrowRight() {
  return <MaterialIcon name="arrowRight" size={12} />;
}

export interface GridChoice {
  label: string;
  value: string | null;
  expression?: 'default' | 'now';
  disabled?: boolean;
}

export interface GridEditing {
  canEdit(row: number, col: number): boolean;
  nullable(col: number): boolean;
  choices?(row: number, col: number): GridChoice[];
  changed(row: number, col: number): boolean;
  change(row: number, col: number, value: string | null, group?: object): void;
  cancelEdit?(group: object): boolean;
  isDefault?(row: number, col: number): boolean;
  canDefault?(row: number, col: number): boolean;
  setDefault?(row: number, col: number, group?: object): void;
  isNow?(row: number, col: number): boolean;
  setNow?(row: number, col: number, group?: object): void;
}

/** Table-level actions shown in the context menu; each is independently optional so the caller
 *  can omit whichever aren't allowed (e.g. no insert privilege) without hiding the rest. */
export interface TableGridActions {
  onAddRow?(): void;
  structureLabel?: string;
  onDuplicateRows?(rowIndexes: number[]): void;
  onPasteRows?(clipboard: GridRowsClipboard): void;
  onDeleteRows?(rowIndexes: number[]): void;
  onQuickFilter?(column: string, op: FilterOp, value?: string): void;
  onImport?(format: 'csv' | 'json' | 'sql'): void;
  /** Dialect-correct INSERT statement text for the given columns/rows (async: needs a main-process round-trip). */
  onFormatInsert?(columns: ResultColumn[], rows: Cell[][]): Promise<string>;
}

const QUICK_FILTER_OPS: { op: FilterOp; label: string; needsValue: boolean }[] = [
  { op: '=', label: '=', needsValue: true },
  { op: '!=', label: '<>', needsValue: true },
  { op: '<', label: '<', needsValue: true },
  { op: '<=', label: '<=', needsValue: true },
  { op: '>', label: '>', needsValue: true },
  { op: '>=', label: '>=', needsValue: true },
  { op: 'contains', label: 'Contains', needsValue: true },
  { op: 'not_contains', label: 'Not contains', needsValue: true },
  { op: 'starts_with', label: 'Has prefix', needsValue: true },
  { op: 'ends_with', label: 'Has suffix', needsValue: true },
  { op: 'in', label: 'IN', needsValue: true },
  { op: 'not_in', label: 'NOT IN', needsValue: true },
  { op: 'is_null', label: 'IS NULL', needsValue: false },
  { op: 'is_not_null', label: 'IS NOT NULL', needsValue: false },
];

function renderCell(c: Cell) {
  if (c === null) return <span className="null">NULL</span>;
  if (c === '') return <span className="emptystr">(empty)</span>;
  if (isBinaryCell(c)) return <span className="bin">{`0x${c.$binary}${c.truncated ? '…' : ''} (${c.bytes} B)`}</span>;
  if (typeof c === 'boolean') return <span>{c ? 'true' : 'false'}</span>;
  const s = String(c);
  return <span>{s.length > 500 ? s.slice(0, 500) + '…' : s.replace(/\n/g, '↵')}</span>;
}

function initialWidths(columns: ResultColumn[], rows: Cell[][], sampleLimit = 60, fitContent = false): number[] {
  return columns.map((col, i) => {
    // Header shows the name and the type side by side.
    let w = col.name.length * 7.5 + col.type.length * 6.2 + 30;
    for (let r = 0; r < Math.min(rows.length, sampleLimit); r++) {
      const v = rows[r][i];
      const len = v === null ? 4 : isBinaryCell(v) ? 24 : String(v).length;
      w = Math.max(w, Math.min(len, fitContent ? 501 : 60) * 7.4 + 18);
    }
    return Math.round(Math.max(70, Math.min(w, fitContent ? 4000 : 380)));
  });
}

type GridCellLink = { label: string; open(): void };

type GridMenu = {
  x: number;
  y: number;
  columnName?: string;
  columnIndex?: number;
  foreignLinks?: GridCellLink[];
  suggestion?: { column: string; value: string | null };
};

type DataGridProps = {
  columns: ResultColumn[];
  rows: Cell[][];
  scrollPosition?: { current: { top: number; left: number } | null };
  sort?: Sort;
  onSort?: (column: string) => void;
  onSetSort?: (sort: Sort | undefined) => void;
  onFilterColumn?: (column: string) => void;
  onColumnSuggestions?: (column: string) => void;
  hasColumnSuggestions?: (column: string) => boolean;
  enableCellSuggestions?: boolean;
  rowOffset?: number;
  expandRows?: boolean;
  emptyText?: string;
  editing?: GridEditing;
  onRefresh?(): void;
  showRefreshShortcut?: boolean;
  onExportPage?(): void;
  tableActions?: TableGridActions;
  cellLinks?(row: number, column: number): GridCellLink[];
  isNewRow?(row: number): boolean;
  isDeletedRow?(row: number): boolean;
  onFocusedColumnChange?(column: string | null): void;
  focusCell?: { row: number; column: number; version: number };
};

export function DataGrid(props: DataGridProps) {
  const key = JSON.stringify(props.columns.map(({ name, type }) => [name, type]));
  const [layout, setLayout] = useState<{ key: string; order: number[]; hidden: number[] }>(() => ({
    key, order: props.columns.map((_, i) => i), hidden: [],
  }));
  const current = useMemo(() => layout.key === key ? layout : { key, order: props.columns.map((_, i) => i), hidden: [] }, [layout, key]);
  const visible = useMemo(() => current.order.filter((i) => !current.hidden.includes(i)), [current]);
  const visibleColumns = useMemo(() => visible.map((i) => props.columns[i]), [visible, props.columns]);
  const visibleRows = useMemo(() => props.rows.map((row) => visible.map((i) => row[i])), [visible, props.rows]);
  useEffect(() => {
    const column = props.focusCell?.column;
    if (column !== undefined && current.hidden.includes(column)) {
      setLayout({ ...current, hidden: current.hidden.filter((i) => i !== column) });
    }
  }, [props.focusCell, current]);
  const editing = props.editing;
  const projectedEditing: GridEditing | undefined = editing && {
    canEdit: (row, col) => editing.canEdit(row, visible[col]),
    nullable: (col) => editing.nullable(visible[col]),
    changed: (row, col) => editing.changed(row, visible[col]),
    change: (row, col, value, group) => editing.change(row, visible[col], value, group),
    ...(editing.cancelEdit && { cancelEdit: editing.cancelEdit }),
    ...(editing.choices && { choices: (row: number, col: number) => editing.choices!(row, visible[col]) }),
    ...(editing.isDefault && { isDefault: (row: number, col: number) => editing.isDefault!(row, visible[col]) }),
    ...(editing.canDefault && { canDefault: (row: number, col: number) => editing.canDefault!(row, visible[col]) }),
    ...(editing.setDefault && { setDefault: (row: number, col: number, group?: object) => editing.setDefault!(row, visible[col], group) }),
    ...(editing.isNow && { isNow: (row: number, col: number) => editing.isNow!(row, visible[col]) }),
    ...(editing.setNow && { setNow: (row: number, col: number, group?: object) => editing.setNow!(row, visible[col], group) }),
  };
  const focusColumn = props.focusCell ? visible.indexOf(props.focusCell.column) : -1;
  return <DataGridContent {...props}
    columns={visibleColumns}
    rows={visibleRows}
    editing={projectedEditing}
    tableActions={props.tableActions && {
      ...props.tableActions,
      ...(props.tableActions.onPasteRows && {
        onPasteRows: (clipboard: GridRowsClipboard) => props.tableActions!.onPasteRows!({
          ...clipboard, columns: clipboard.columns ?? visibleColumns.map(({ name }) => name),
        }),
      }),
    }}
    cellLinks={props.cellLinks && ((row, col) => props.cellLinks!(row, visible[col]))}
    focusCell={props.focusCell && focusColumn >= 0 ? { ...props.focusCell, column: focusColumn } : undefined}
    onHideColumn={(index) => setLayout({ ...current, hidden: [...current.hidden, visible[index]] })}
    onShowAllColumns={() => setLayout({ ...current, hidden: [] })}
    hasHiddenColumns={current.hidden.length > 0}
    onResetColumnPositions={() => setLayout({ ...current, order: props.columns.map((_, i) => i) })}
    onMoveColumn={(from, to) => {
      const source = visible[from];
      const target = visible[to];
      if (source === target) return;
      const order = current.order.filter((i) => i !== source);
      order.splice(order.indexOf(target) + (from < to ? 1 : 0), 0, source);
      setLayout({ ...current, order });
    }} />;
}

export function DataGridContent({
  columns,
  rows,
  sort,
  onSort,
  onSetSort,
  onFilterColumn,
  onColumnSuggestions,
  hasColumnSuggestions,
  enableCellSuggestions = false,
  onHideColumn,
  onShowAllColumns,
  hasHiddenColumns,
  onResetColumnPositions,
  onMoveColumn,
  rowOffset = 0,
  expandRows = false,
  emptyText = 'No rows',
  editing,
  onRefresh,
  showRefreshShortcut = false,
  onExportPage,
  tableActions,
  cellLinks,
  isNewRow,
  isDeletedRow,
  focusCell,
  onFocusedColumnChange,
  scrollPosition,
}: DataGridProps & {
  onHideColumn?: (index: number) => void;
  onShowAllColumns?: () => void;
  hasHiddenColumns?: boolean;
  onResetColumnPositions?: () => void;
  onMoveColumn?: (from: number, to: number) => void;
}) {
  const sc = useShortcuts();
  const toast = useApp((state) => state.toast);
  const wrap = useRef<HTMLDivElement>(null);
  const colKey = columns.map((c) => c.name + ':' + c.type).join('|');
  const [widths, setWidths] = useState<number[]>(() => initialWidths(columns, rows));
  // `anchor` is where a selection started (mousedown / plain click); `sel` is the "focus" cell —
  // the one keyboard navigation and cell editing act on.
  // anchor === sel is a single cell; otherwise they bound a drag/shift-extended rectangle.
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [jsonEditor, setJsonEditor] = useState<{ r: number; c: number; text: string; isNull: boolean; typed?: boolean } | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ col: ResultColumn; value: Cell; expression?: 'DEFAULT' | 'NOW()' } | null>(null);
  const [editor, setEditor] = useState<{ r: number; c: number; initial: string | null; initialDefault?: boolean; initialNow?: boolean; typed?: boolean } | null>(null);
  const [menu, setMenu] = useState<GridMenu | null>(null);
  const draggedColumn = useRef<number | null>(null);
  const dragging = useRef(false);
  const editOnClick = useRef<{ r: number; c: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusBeforeMenu = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setWidths(initialWidths(columns, rows));
    setAnchor(null);
    setSel(null);
    setEditor(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colKey]);

  const focusedColumn = sel && sel.r < rows.length ? columns[sel.c]?.name ?? null : null;
  useEffect(() => {
    onFocusedColumnChange?.(focusedColumn);
    return () => onFocusedColumnChange?.(null);
  }, [focusedColumn, onFocusedColumnChange]);

  function beginSelect(r: number, c: number, extend: boolean) {
    if (!extend || !anchor) setAnchor({ r, c });
    setSel({ r, c });
    dragging.current = true;
    const up = () => {
      dragging.current = false;
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mouseup', up);
  }

  function extendSelect(r: number, c: number) {
    if (!dragging.current) return;
    if (editOnClick.current && (editOnClick.current.r !== r || editOnClick.current.c !== c)) editOnClick.current = null;
    setSel({ r, c });
  }

  const rangeBounds = anchor && sel
    ? { r1: Math.min(anchor.r, sel.r), r2: Math.max(anchor.r, sel.r), c1: Math.min(anchor.c, sel.c), c2: Math.max(anchor.c, sel.c) }
    : null;
  const inRange = (r: number, c: number) => !!rangeBounds && r >= rangeBounds.r1 && r <= rangeBounds.r2 && c >= rangeBounds.c1 && c <= rangeBounds.c2;
  // Every row touched by the selection gets the same tint across its whole width, even outside
  // the selected columns, so it's easy to see which rows the selection spans.
  const inActiveRow = (r: number) => !!rangeBounds && r >= rangeBounds.r1 && r <= rangeBounds.r2;
  // A single continuous border around the dragged rectangle, built from per-cell edge
  // box-shadows (so touching cells don't each draw their own inner border).
  function rangeEdgeShadow(r: number, c: number): string | undefined {
    if (!rangeBounds || !inRange(r, c)) return undefined;
    const edges: string[] = [];
    if (r === rangeBounds.r1) edges.push('inset 0 2px 0 0 var(--primary)');
    if (r === rangeBounds.r2) edges.push('inset 0 -2px 0 0 var(--primary)');
    if (c === rangeBounds.c1) edges.push('inset 2px 0 0 0 var(--primary)');
    if (c === rangeBounds.c2) edges.push('inset -2px 0 0 0 var(--primary)');
    return edges.length ? edges.join(', ') : undefined;
  }

  const rowNumW = Math.max(44, String(rowOffset + rows.length).length * 8 + 18);
  const total = rowNumW + widths.reduce((a, b) => a + b, 0);

  const v = useVirtualizer({ count: rows.length, getScrollElement: () => wrap.current, estimateSize: () => ROW_H, overscan: 12,
    initialOffset: scrollPosition?.current?.top ?? 0,
  });

  useLayoutEffect(() => {
    const viewport = wrap.current;
    const position = scrollPosition?.current;
    if (!viewport || !position) return;
    viewport.scrollTop = position.top;
    viewport.scrollLeft = position.left;
  }, [scrollPosition]);

  useEffect(() => {
    if (!focusCell || !rows[focusCell.row]) return;
    const selection = { r: focusCell.row, c: focusCell.column };
    setAnchor(selection);
    setSel(selection);
    v.scrollToIndex(selection.r);
    wrap.current?.focus();
    if (editing?.canEdit(selection.r, selection.c)) openCell(selection.r, selection.c);
    // A focus request is issued only when rows are added; typing must not reopen the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusCell]);

  const startResize = (i: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = widths[i];
    const move = (ev: MouseEvent) => setWidths((ws) => ws.map((w, j) => (j === i ? Math.max(50, w0 + ev.clientX - x0) : w)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  function openCell(r: number, c: number, typed?: string) {
    const value = rows[r][c];
    if (editing?.canEdit(r, c) && (columns[c].kind === 'json' || /^jsonb?$/i.test(columns[c].type.trim()))) {
      setJsonEditor({ r, c, text: typed ?? (value === null ? '' : cellToText(value)), isNull: typed === undefined && value === null, typed: typed !== undefined });
      setJsonError(null);
      return;
    }
    if (editing?.canEdit(r, c)) {
      const session = {
        r, c, initial: value === null ? null : cellToText(value), typed: typed !== undefined,
        initialDefault: editing.isDefault?.(r, c), initialNow: editing.isNow?.(r, c),
      };
      setEditor(session);
      if (typed !== undefined) editing.change(r, c, typed, session);
    } else setViewer({ col: columns[c], value, expression: editing?.isNow?.(r, c) ? 'NOW()' : editing?.isDefault?.(r, c) ? 'DEFAULT' : undefined });
  }

  function finishEdit() {
    setEditor(null);
    wrap.current?.focus();
  }

  function onTabKeyDown(event: ReactKeyboardEvent) {
    if (event.key !== 'Tab' || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const current = editor ?? sel;
    if (!current || !rows.length || !columns.length) return;
    // Own tab navigation before editor controls can consume it or receive focus.
    event.preventDefault();
    event.stopPropagation();
    const index = Math.max(0, Math.min(rows.length * columns.length - 1,
      current.r * columns.length + current.c + (event.shiftKey ? -1 : 1)));
    const next = { r: Math.floor(index / columns.length), c: index % columns.length };
    setAnchor(next);
    setSel(next);
    if (expandRows) wrap.current?.querySelector(`[data-grid-row="${next.r}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    else v.scrollToIndex(next.r);
    const viewport = wrap.current;
    if (viewport) {
      const left = rowNumW + widths.slice(0, next.c).reduce((sum, width) => sum + width, 0);
      const right = left + widths[next.c];
      if (left < viewport.scrollLeft) viewport.scrollLeft = left;
      else if (right > viewport.scrollLeft + viewport.clientWidth) viewport.scrollLeft = right - viewport.clientWidth;
    }
    if (editor && editing?.canEdit(next.r, next.c)) openCell(next.r, next.c);
    else finishEdit();
  }

  // ---------------------------------------------------------------------------
  // Selection helpers shared by keyboard copy and the context menu
  // ---------------------------------------------------------------------------

  function rangeRows(c1: number, c2: number): Cell[][] {
    if (!rangeBounds) return [];
    const out: Cell[][] = [];
    for (let r = rangeBounds.r1; r <= rangeBounds.r2; r++) {
      const row: Cell[] = [];
      for (let c = c1; c <= c2; c++) row.push(rows[r]?.[c] ?? null);
      out.push(row);
    }
    return out;
  }

  function rangeRowIndexes(): number[] {
    if (!rangeBounds) return [];
    const out: number[] = [];
    for (let r = rangeBounds.r1; r <= rangeBounds.r2; r++) out.push(r);
    return out;
  }

  function copySelectedCells() {
    if (rangeBounds && (rangeBounds.r1 !== rangeBounds.r2 || rangeBounds.c1 !== rangeBounds.c2)) {
      void navigator.clipboard.writeText(toTsv(columns.slice(rangeBounds.c1, rangeBounds.c2 + 1), rangeRows(rangeBounds.c1, rangeBounds.c2)));
    } else if (sel) {
      void navigator.clipboard.writeText(cellToText(rows[sel.r]?.[sel.c] ?? null, 'NULL'));
    }
  }

  function copyRowsPlain() {
    if (!rangeBounds) return;
    void copyGridRows(columns, rangeRows(0, columns.length - 1),
      rangeRowIndexes().map((row) => columns.map((_, col) => !!editing?.isDefault?.(row, col))),
      rangeRowIndexes().map((row) => columns.map((_, col) => !!editing?.isNow?.(row, col)))).catch(reportClipboardError);
  }

  function reportClipboardError(error: unknown) {
    toast('error', `Clipboard: ${error instanceof Error ? error.message : String(error)}`);
  }

  async function copyAs(format: (typeof GRID_COPY_FORMATS)[number]['format'], scope: 'rows' | 'cells') {
    const c1 = scope === 'rows' ? 0 : (rangeBounds?.c1 ?? 0);
    const c2 = scope === 'rows' ? columns.length - 1 : (rangeBounds?.c2 ?? columns.length - 1);
    const cols = columns.slice(c1, c2 + 1);
    const data = rangeRows(c1, c2);
    if (!data.length) return;
    switch (format) {
      case 'plain':
        if (scope === 'rows') {
          await copyGridRows(cols, data, rangeRowIndexes().map((row) => cols.map((_, col) => !!editing?.isDefault?.(row, col)))).catch(reportClipboardError);
          return;
        }
        void navigator.clipboard.writeText(toTsv(cols, data));
        return;
      case 'json':
        void navigator.clipboard.writeText(toJsonRows(cols, data));
        return;
      case 'html':
        void writeClipboardHtml(toHtmlTable(cols, data), toTsv(cols, data));
        return;
      case 'markdown':
        void navigator.clipboard.writeText(toMarkdownTable(cols, data));
        return;
      case 'csv':
        void navigator.clipboard.writeText(csvRows(data));
        return;
      case 'csv-header':
        void navigator.clipboard.writeText(toCsv(cols, data));
        return;
      case 'insert':
        if (!tableActions?.onFormatInsert) return;
        try {
          const text = await tableActions.onFormatInsert(cols, data);
          void navigator.clipboard.writeText(text);
        } catch {
          // The caller's onFormatInsert is responsible for surfacing its own errors (e.g. a toast).
        }
    }
  }

  function copyAllColumnValues() {
    if (!sel) return;
    void navigator.clipboard.writeText(rows.map((r) => cellToText(r[sel.c] ?? null, 'NULL')).join('\n'));
  }

  function setSelectedValues(value: string | null) {
    if (!editing || !rangeBounds) return;
    for (let r = rangeBounds.r1; r <= rangeBounds.r2; r++) {
      for (let c = rangeBounds.c1; c <= rangeBounds.c2; c++) {
        if (editing.canEdit(r, c) && (value === null ? editing.nullable(c) : true)) editing.change(r, c, value);
      }
    }
  }

  function pasteText(text: string, mode: 'auto' | 'rows' | 'cells' | 'fill') {
    const clipboard = gridRowsFromText(text);
    if (tableActions?.onPasteRows && (mode === 'rows' || (mode === 'auto' &&
      (clipboard.columns || clipboard.rows.every((row) => row.length === columns.length))))) {
      tableActions.onPasteRows(clipboard);
      return;
    }
    if (mode === 'rows') {
      toast('error', 'This table is not available for inserting rows.');
      return;
    }
    if (!editing || !sel) return;
    const grid = clipboard.rows;
    if (mode === 'fill') {
      if (!rangeBounds) return;
      const cell = grid[0]?.[0] ?? '';
      const value = cell === null ? null : cellToText(cell);
      for (let r = rangeBounds.r1; r <= rangeBounds.r2; r++) {
        for (let c = rangeBounds.c1; c <= rangeBounds.c2; c++) {
          if (editing.canEdit(r, c)) editing.change(r, c, value);
        }
      }
      return;
    }
    const startR = anchor?.r ?? sel.r;
    const startC = anchor?.c ?? sel.c;
    grid.forEach((line, dr) => {
      line.forEach((value, dc) => {
        const r = startR + dr;
        const c = startC + dc;
        if (r < rows.length && c < columns.length && editing.canEdit(r, c)) editing.change(r, c, value === null ? null : cellToText(value));
      });
    });
  }

  async function pasteFromClipboard(mode: 'auto' | 'rows' | 'cells' | 'fill') {
    try {
      pasteText(await navigator.clipboard.readText(), mode);
    } catch (error) {
      reportClipboardError(error);
    }
  }

  function saveCellSuggestion(suggestion: NonNullable<GridMenu['suggestion']>) {
    if (suggestion.value === null) return;
    try {
      const added = addColumnSuggestion(suggestion.column, suggestion.value);
      toast(added ? 'ok' : 'info', { id: added ? 'notification.suggestionAdded' : 'notification.suggestionExists', values: { column: suggestion.column } });
    } catch (error) {
      toast('error', { id: 'notification.suggestionSaveError', values: { detail: error instanceof Error ? error.message : String(error) } });
    }
  }

  function quickFilter(op: FilterOp) {
    if (!tableActions?.onQuickFilter || !sel) return;
    const column = columns[sel.c].name;
    const needsValue = QUICK_FILTER_OPS.find((o) => o.op === op)?.needsValue;
    tableActions.onQuickFilter(column, op, needsValue ? cellToText(rows[sel.r]?.[sel.c] ?? null, '') : undefined);
  }

  function handleCopyShortcut(e: ReactKeyboardEvent): boolean {
    if (!rangeBounds || e.nativeEvent.isComposing) return false;
    for (const scope of ['cells', 'rows'] as const) {
      for (const { format } of GRID_COPY_FORMATS) {
        if (format === 'insert' && !tableActions?.onFormatInsert) continue;
        if (!matchesAccelerator(e, effectiveAccelerator(`grid-copy-${scope}-${format}`, sc.overrides))) continue;
        e.preventDefault();
        e.stopPropagation();
        setMenu(null);
        void copyAs(format, scope);
        wrap.current?.focus();
        return true;
      }
    }
    return false;
  }

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (editor || e.nativeEvent.isComposing || (e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable="true"]'))) return;
    if (tableActions?.onDeleteRows && !tableActions.structureLabel && sel &&
      matchesAccelerator(e, effectiveAccelerator('grid-delete-rows', sc.overrides))) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) tableActions.onDeleteRows(rangeRowIndexes());
      return;
    }
    if (tableActions?.onAddRow && matchesAccelerator(e, effectiveAccelerator('grid-add-row', sc.overrides))) {
      e.preventDefault();
      tableActions.onAddRow();
      return;
    }
    if (tableActions?.onDuplicateRows && sel && matchesAccelerator(e, effectiveAccelerator('grid-duplicate-rows', sc.overrides))) {
      e.preventDefault();
      tableActions.onDuplicateRows(rangeRowIndexes());
      return;
    }
    if (matchesAccelerator(e, effectiveAccelerator('sys-paste', sc.overrides)) && (editing || tableActions?.onPasteRows)) {
      e.preventDefault();
      void pasteFromClipboard('auto');
      return;
    }
    if (editing && matchesAccelerator(e, effectiveAccelerator('grid-paste-fill', sc.overrides))) {
      e.preventDefault();
      void pasteFromClipboard('fill');
      return;
    }
    if (!sel) return;
    if (handleCopyShortcut(e)) return;
    if (matchesAccelerator(e, effectiveAccelerator('sys-select-all', sc.overrides))) {
      if (!rows.length || !columns.length) return;
      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      setAnchor({ r: 0, c: 0 });
      setSel({ r: rows.length - 1, c: columns.length - 1 });
      return;
    }
    if (matchesAccelerator(e, effectiveAccelerator('sys-copy', sc.overrides))) {
      const sc = window.getSelection()?.toString();
      if (sc) return; // let the browser copy a text selection
      e.preventDefault();
      copyRowsPlain();
      return;
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      const r = Math.max(0, Math.min(rows.length - 1, sel.r + m[0]));
      const c = Math.max(0, Math.min(columns.length - 1, sel.c + m[1]));
      setSel({ r, c });
      if (!e.shiftKey) setAnchor({ r, c });
      if (expandRows) wrap.current?.querySelector(`[data-grid-row="${r}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      else v.scrollToIndex(r);
    }
    if ((e.key === 'Enter' || e.key === 'F2') && rows[sel.r]) {
      e.preventDefault();
      openCell(sel.r, sel.c);
      return;
    }
    const singleSelection = anchor?.r === sel.r && anchor.c === sel.c;
    if (singleSelection && editing?.canEdit(sel.r, sel.c) &&
      !e.metaKey && ((!e.ctrlKey && !e.altKey) || e.getModifierState('AltGraph')) && /^\P{C}$/u.test(e.key)) {
      e.preventDefault();
      openCell(sel.r, sel.c, e.key);
    }
  };

  // ---------------------------------------------------------------------------
  // Context menu
  // ---------------------------------------------------------------------------

  function openMenu(next: GridMenu) {
    focusBeforeMenu.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditor(null);
    setMenu(next);
  }

  function invoke(action: () => void) {
    setMenu(null);
    action();
  }

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) return;
    element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - element.offsetHeight - 8))}px`;
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenu(null);
    };
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  function onMenuKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!menu?.foreignLinks && menu?.columnName === undefined && handleCopyShortcut(event)) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      setMenu(null);
      focusBeforeMenu.current?.focus();
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const root = (event.target as HTMLElement).closest('[role="menu"]') ?? event.currentTarget;
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')).filter(
      (button) => button.closest('[role="menu"]') === root,
    );
    const index = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === 'Home') buttons[0]?.focus();
    else if (event.key === 'End') buttons.at(-1)?.focus();
    else buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  }

  const singleCell = !rangeBounds || (rangeBounds.r1 === rangeBounds.r2 && rangeBounds.c1 === rangeBounds.c2);
  const selectedRows = rangeRowIndexes();
  const selectedCellCount = rangeBounds ? (rangeBounds.r2 - rangeBounds.r1 + 1) * (rangeBounds.c2 - rangeBounds.c1 + 1) : 0;
  const canEditFocus = !!editing && !!sel && editing.canEdit(sel.r, sel.c);
  const showValueActions = !!editing && !tableActions?.structureLabel;
  const menuColumnName = menu?.columnName;
  const showRowActions = !!tableActions?.onAddRow ||
    (!!tableActions?.onDuplicateRows && (!tableActions.structureLabel || selectedRows.length > 0));
  function copyAsItems(scope: 'rows' | 'cells') {
    return GRID_COPY_FORMATS.filter(({ format }) => format !== 'insert' || tableActions?.onFormatInsert).map(({ format, label }) => (
      <span key={format} style={{ display: 'contents' }}>
        {(format === 'csv' || format === 'insert') && <div className="conn-menu-separator" role="separator" />}
        <ContextMenuItem icon={format === 'insert' ? 'sql' : 'file'} label={label} shortcut={`grid-copy-${scope}-${format}`}
          onClick={() => invoke(() => void copyAs(format, scope))} />
      </span>
    ));
  }

  const header = useMemo(
    () => (
      <div className="grid-head" style={{ width: total }}>
        <div className="ghead" style={{ width: rowNumW, position: 'sticky', left: 0, zIndex: 3, background: 'var(--bg-sunken)' }} />
        {columns.map((c, i) => (
          <div
            key={i}
            className={`ghead${onSort ? ' sortable' : ''}`}
            style={{ width: widths[i] }}
            title={`${c.name} · ${c.type}${onSort ? ' — click to sort' : ''}`}
            draggable={!!onMoveColumn}
            onDragStart={(event) => {
              draggedColumn.current = i;
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-earthql-grid-column', String(i));
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('application/x-earthql-grid-column')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            }}
            onDrop={(event) => {
              if (draggedColumn.current === null) return;
              event.preventDefault();
              event.stopPropagation();
              onMoveColumn?.(draggedColumn.current, i);
              draggedColumn.current = null;
            }}
            onDragEnd={() => { draggedColumn.current = null; }}
            onClick={() => onSort?.(c.name)}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openMenu({ x: event.clientX, y: event.clientY, columnName: c.name, columnIndex: i });
            }}
          >
            <span className="hname">{c.name}</span>
            {onColumnSuggestions && hasColumnSuggestions?.(c.name) && <button type="button"
              className="grid-suggestion-filter" title="Filter by saved suggestions" aria-label={`Filter ${c.name} by saved suggestions`}
              onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); onColumnSuggestions(c.name); }}>
              <MaterialIcon name="filter" size={13} />
            </button>}
            <span className="htype">{c.type}</span>
            {[sort, ...(sort?.then ?? [])].map((item, index) => item?.column === c.name
              ? <span className="sort" key={index}><GridChevron direction={item.dir === 'asc' ? 'up' : 'down'} />{sort?.then?.length ? index + 1 : null}</span>
              : null)}
            <span className="resize" title="Double-click to fit column" onMouseDown={(e) => startResize(i, e)} onClick={(e) => e.stopPropagation()}
              onDoubleClick={(event) => {
                event.stopPropagation();
                const [width] = initialWidths([c], rows.map((row) => [row[i]]), rows.length);
                setWidths((current) => current.map((value, index) => index === i ? width : value));
              }} />
          </div>
        ))}
      </div>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columns, rows, widths, sort, onSort, onMoveColumn, onColumnSuggestions, hasColumnSuggestions, total, rowNumW],
  );

  return (
    <>
      <div className={expandRows ? "grid-wrap expand-rows" : "grid-wrap"} ref={wrap} tabIndex={0}
        onScroll={(event) => {
          if (scrollPosition) scrollPosition.current = { top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft };
        }}
        onKeyDown={onKeyDown} onKeyDownCapture={onTabKeyDown}
        onPaste={(event) => {
          if (editor || (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable="true"]')) ||
            (!editing && !tableActions?.onPasteRows)) return;
          event.preventDefault();
          try { pasteText(event.clipboardData.getData('text/plain'), 'auto'); }
          catch (error) { reportClipboardError(error); }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setAnchor(null);
          setSel(null);
          wrap.current?.focus();
          openMenu({ x: event.clientX, y: event.clientY });
        }}>
        <div className="grid" style={{ width: total, height: expandRows ? 31 + Math.max(rows.length * ROW_H, rows.length ? 0 : 48) : v.getTotalSize() + 31 }}>
          {header}
          {rows.length === 0 && <div className="tree-msg" style={{ padding: 16 }}>{emptyText}</div>}
          {(expandRows ? rows.map((_, index) => ({ key: index, index, start: index * ROW_H })) : v.getVirtualItems()).map((vr) => {
            const row = rows[vr.index];
            return (
              <div key={vr.key} data-grid-row={vr.index} className={`grid-row${isNewRow?.(vr.index) ? ' pending-insert' : ''}${isDeletedRow?.(vr.index) ? ' pending-delete' : ''}`} style={{ top: vr.start + 31, height: ROW_H, width: total }}>
                <div className="gcell rownum" title={isDeletedRow?.(vr.index) ? 'Pending deletion — Save to delete this row' :
                  isNewRow?.(vr.index) ? 'Pending insert — Save to add this row' : undefined} style={{ width: rowNumW }} onContextMenu={tableActions?.structureLabel ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (!selectedRows.includes(vr.index)) {
                    setAnchor({ r: vr.index, c: 0 });
                    setSel({ r: vr.index, c: 0 });
                  }
                  openMenu({ x: event.clientX, y: event.clientY });
                } : undefined}>
                  {isDeletedRow?.(vr.index) ? '−' : isNewRow?.(vr.index) ? '+' : rowOffset + vr.index + 1}
                </div>
                {columns.map((col, ci) => {
                  const links = cellLinks?.(vr.index, ci) ?? [];
                  const linkLabel = links.length > 1 ? 'Open foreign key references' : links[0]?.label;
                  const choices = !links.length && editing?.canEdit(vr.index, ci) ? editing.choices?.(vr.index, ci) : undefined;
                  const dateTimeChoices = choices?.some((choice) => choice.expression === 'now');
                  const selectedChoice = dateTimeChoices && choices ? choices.findIndex((choice) =>
                    editing?.isNow?.(vr.index, ci) ? choice.expression === 'now' :
                      editing?.isDefault?.(vr.index, ci) ? choice.expression === 'default' :
                        row[ci] === null && !choice.expression && choice.value === null) : -1;
                  const choiceControl = !!choices?.length && <span className="grid-cell-choice">
                    <MaterialIcon name="expand" size={12} />
                    <select aria-label={`Choose ${col.name}, row ${rowOffset + vr.index + 1}`} value={selectedChoice >= 0 ? selectedChoice : ''}
                      tabIndex={-1}
                      onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                      onChange={(event) => {
                        const choice = choices[Number(event.target.value)];
                        if (!choice || choice.disabled) return;
                        const group = editor?.r === vr.index && editor.c === ci ? editor : undefined;
                        if (choice.expression === 'default') editing?.setDefault?.(vr.index, ci, group);
                        else if (choice.expression === 'now') editing?.setNow?.(vr.index, ci, group);
                        else editing?.change(vr.index, ci, choice.value, group);
                        if (group) finishEdit();
                      }}>
                      <option value="" disabled><UiLabel>Choose a value</UiLabel></option>
                      {choices.map((choice, index) => <option key={index} value={index} disabled={choice.disabled}>{choice.label}</option>)}
                    </select>
                  </span>;
                  return (
                  <div
                    key={ci}
                    className={`gcell${col.kind === 'number' ? ' num' : ''}${inRange(vr.index, ci) ? ' range' : inActiveRow(vr.index) ? ' row-active' : ''}${editing?.changed(vr.index, ci) ? ' draft-cell' : ''}`}
                    style={{ width: widths[ci], boxShadow: rangeEdgeShadow(vr.index, ci) }}
                    onMouseDown={(event) => {
                      if (event.button !== 0) return;
                      const sameCell = sel?.r === vr.index && sel.c === ci && anchor?.r === vr.index && anchor.c === ci;
                      editOnClick.current = sameCell && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
                        editing?.canEdit(vr.index, ci) ? { r: vr.index, c: ci } : null;
                      beginSelect(vr.index, ci, event.shiftKey);
                    }}
                    onClick={() => {
                      const target = editOnClick.current;
                      editOnClick.current = null;
                      if (target?.r === vr.index && target.c === ci && editing?.canEdit(vr.index, ci)) openCell(vr.index, ci);
                    }}
                    onMouseLeave={() => {
                      if (dragging.current) editOnClick.current = null;
                    }}
                    onMouseEnter={(event) => { if (event.buttons === 1) extendSelect(vr.index, ci); }}
                    onDoubleClick={() => { if (!editing?.canEdit(vr.index, ci)) openCell(vr.index, ci); }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      if (!inRange(vr.index, ci)) {
                        setAnchor({ r: vr.index, c: ci });
                        setSel({ r: vr.index, c: ci });
                      }
                      const cell = row[ci];
                      const suggestion = enableCellSuggestions ? {
                        column: col.name,
                        value: cell == null || isBinaryCell(cell) || editing?.isDefault?.(vr.index, ci) || editing?.isNow?.(vr.index, ci) ? null : cellToText(cell),
                      } : undefined;
                      openMenu({ x: event.clientX, y: event.clientY, suggestion });
                    }}
                  >
                    {editor?.r === vr.index && editor.c === ci && editing?.canEdit(vr.index, ci) ? (
                      <div
                        className="grid-cell-editor"
                        data-grid-cell-history={editing.cancelEdit ? true : undefined}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => event.stopPropagation()}
                        onBlur={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget)) setEditor(null);
                        }}
                      >
                        <TextEditor
                          autoFocus
                          inline
                          label={`Edit ${col.name}, row ${rowOffset + vr.index + 1}`}
                          value={editing.isNow?.(vr.index, ci) ? 'NOW()' : cellToText(row[ci])}
                          placeholder={editing.isNow?.(vr.index, ci) ? 'NOW()' : editing.isDefault?.(vr.index, ci) ? 'DEFAULT' : row[ci] === null ? 'NULL' : undefined}
                          initialSelection={editor.typed ? 'end' : 'all'}
                          onChange={(text) => editing.change(vr.index, ci, text, editor)}
                          onKeyDown={(event, view) => {
                            if (event.isComposing) return false;
                            if (event.key === 'Escape' && view.state.selection.ranges.length === 1) {
                              event.stopPropagation();
                              if (!editing.cancelEdit?.(editor)) {
                                if (editor.initialNow) editing.setNow?.(vr.index, ci, editor);
                                else if (editor.initialDefault) editing.setDefault?.(vr.index, ci, editor);
                                else editing.change(vr.index, ci, editor.initial, editor);
                              }
                              finishEdit();
                              return true;
                            }
                            if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
                              event.stopPropagation();
                              finishEdit();
                              return true;
                            }
                            return false;
                          }}
                        />
                        {dateTimeChoices && choiceControl}
                        {!dateTimeChoices && editing.nullable(ci) && (
                          <button type="button" title="Set SQL NULL" onMouseDown={(event) => event.preventDefault()} onClick={() => { editing.change(vr.index, ci, null, editor); finishEdit(); }}>
                            NULL
                          </button>
                        )}
                        {!dateTimeChoices && editing.canDefault?.(vr.index, ci) && <button type="button" title="Use the database default" onMouseDown={(event) => event.preventDefault()}
                          onClick={() => { editing.setDefault?.(vr.index, ci, editor); finishEdit(); }}>DEFAULT</button>}
                      </div>
                    ) : <>
                      {editing?.isNow?.(vr.index, ci) ? <span className="grid-default">NOW()</span> :
                        editing?.isDefault?.(vr.index, ci) ? <span className="grid-default">DEFAULT</span> : renderCell(row[ci])}
                      {choiceControl}
                      {links.length > 0 && (
                        <button type="button" className="grid-foreign-link" aria-label={linkLabel} title={linkLabel} tabIndex={-1}
                          aria-haspopup={links.length > 1 ? 'menu' : undefined}
                          onMouseDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (links.length === 1) links[0].open();
                            else {
                              const { left, bottom } = event.currentTarget.getBoundingClientRect();
                              openMenu({ x: left, y: bottom, foreignLinks: links });
                            }
                          }}><GridArrowRight /></button>
                      )}
                    </>}
                  </div>
                ); })}
              </div>
            );
          })}
        </div>
      </div>
      {menu && (
        <div className={`tab-context-menu grid-context-menu${menu.foreignLinks ? ' grid-foreign-menu' : ''}`} ref={menuRef} role="menu"
          aria-label={menu.foreignLinks ? 'Foreign key references' : menuColumnName === undefined ? 'Cell actions' : 'Column actions'} onKeyDown={onMenuKey}>
          {menu.foreignLinks ? menu.foreignLinks.map(({ label, open }, index) => (
            <ContextMenuItem key={index} icon="arrowRight" label={label} onClick={() => invoke(open)} />
          )) : menuColumnName !== undefined ? (
            <>
            <ContextMenuItem icon="copy" label="Copy name" onClick={() => invoke(() => {
              void navigator.clipboard.writeText(menuColumnName).catch(reportClipboardError);
            })} />
            <div className="conn-menu-separator" role="separator" />
            <ContextMenuItem icon="filter" label="Filter with column" disabled={!onFilterColumn}
              onClick={() => invoke(() => onFilterColumn?.(menuColumnName))} />
            {onColumnSuggestions && <ContextMenuItem icon="filter" label="Column Suggestion…"
              onClick={() => invoke(() => onColumnSuggestions(menuColumnName))} />}
            <ContextMenuItem icon="view" label="Hide this column" disabled={!onHideColumn || columns.length <= 1}
              onClick={() => invoke(() => { if (menu.columnIndex !== undefined) onHideColumn?.(menu.columnIndex); })} />
            <div className="conn-menu-separator" role="separator" />
            <ContextMenuItem icon="expand" label="Expand columns to fit the content"
              onClick={() => invoke(() => setWidths(initialWidths(columns, rows, rows.length, true)))} />
            <ContextMenuItem icon="refresh" label="Reset column positions" disabled={!onResetColumnPositions}
              onClick={() => invoke(() => onResetColumnPositions?.())} />
            <ContextMenuItem icon="view" label="Show all columns" disabled={!hasHiddenColumns}
              onClick={() => invoke(() => onShowAllColumns?.())} />
            <div className="conn-menu-separator" role="separator" />
            <ContextMenuItem icon="chevronUp" label="Sort Ascending" disabled={!onSetSort}
              onClick={() => invoke(() => onSetSort?.({ column: menuColumnName, dir: 'asc' }))} />
            <ContextMenuItem icon="chevron" label="Sort Descending" disabled={!onSetSort}
              onClick={() => invoke(() => onSetSort?.({ column: menuColumnName, dir: 'desc' }))} />
            <ContextSubmenu label="Sort multiple Columns" icon={<ContextMenuIcon name="data" />} disabled={!onSetSort}>
              {(['asc', 'desc'] as const).map((dir) => <ContextMenuItem key={dir}
                icon={dir === 'asc' ? 'chevronUp' : 'chevron'} label={dir === 'asc' ? 'Ascending' : 'Descending'}
                onClick={() => invoke(() => {
                  const previous = sort ? [sort, ...(sort.then ?? [])].map(({ column, dir }) => ({ column, dir })) : [];
                  const index = previous.findIndex(({ column }) => column === menuColumnName);
                  if (index >= 0) previous[index] = { column: menuColumnName, dir };
                  else previous.push({ column: menuColumnName, dir });
                  const [first, ...then] = previous;
                  onSetSort?.({ ...first, ...(then.length ? { then } : {}) });
                })} />)}
            </ContextSubmenu>
            <div className="conn-menu-separator" role="separator" />
            <ContextMenuItem icon="close" label="Remove sort" disabled={!onSetSort || !sort}
              onClick={() => invoke(() => onSetSort?.(undefined))} />
            </>
          ) : <>
          {onRefresh && <>
            <ContextMenuItem icon="refresh" label="Refresh" shortcut={showRefreshShortcut ? 'refresh' : undefined} onClick={() => invoke(onRefresh)} />
            <div className="conn-menu-separator" role="separator" />
          </>}
          {showValueActions && editing && (
            <ContextSubmenu label="Set Value" icon={<ContextMenuIcon name="edit" />} disabled={!canEditFocus}>
              <ContextMenuItem icon="empty" label="EMPTY" onClick={() => invoke(() => setSelectedValues(''))} />
              <ContextMenuItem icon="null" label="NULL" disabled={!!sel && !editing.nullable(sel.c)} onClick={() => invoke(() => setSelectedValues(null))} />
              <ContextMenuItem icon="default" label="DEFAULT" disabled={!sel || !editing.canDefault?.(sel.r, sel.c)} onClick={() => invoke(() => {
                if (!rangeBounds) return;
                for (let r = rangeBounds.r1; r <= rangeBounds.r2; r++) for (let c = rangeBounds.c1; c <= rangeBounds.c2; c++) {
                  if (editing.canDefault?.(r, c)) editing.setDefault?.(r, c);
                }
              })} />
            </ContextSubmenu>
          )}
          <ContextSubmenu label="Copy" fitContent icon={<ContextMenuIcon name="copy" />} disabled={!rangeBounds}>
            <ContextMenuItem icon="copy" label={`Copy ${rangeBounds ? plural(selectedRows.length, 'Row') : 'Rows'}`}
              shortcut="sys-copy" disabled={!rangeBounds} onClick={() => invoke(copyRowsPlain)} />
            <ContextSubmenu label={rangeBounds ? `Copy ${plural(selectedRows.length, 'Row')} As` : 'Copy Rows As'}
              fitContent icon={<ContextMenuIcon name="file" />} disabled={!rangeBounds}>
              {copyAsItems('rows')}
            </ContextSubmenu>
            <ContextMenuItem icon="copy" label={`Copy ${rangeBounds ? plural(selectedCellCount, 'Cell') : 'Selected Cells'}`}
              disabled={!rangeBounds} onClick={() => invoke(copySelectedCells)} />
            <ContextSubmenu label={rangeBounds ? `Copy ${plural(selectedCellCount, 'Cell')} As` : 'Copy Selected Cells As'}
              fitContent icon={<ContextMenuIcon name="file" />} disabled={!rangeBounds}>
              {copyAsItems('cells')}
            </ContextSubmenu>
            <ContextMenuItem icon="data" label="Copy All Column Values" disabled={!sel} onClick={() => invoke(copyAllColumnValues)} />
          </ContextSubmenu>
          {showValueActions && (
            <ContextSubmenu label="Paste" icon={<ContextMenuIcon name="paste" />}>
              {tableActions?.onPasteRows && <ContextMenuItem icon="paste" label="Paste Rows" shortcut="sys-paste"
                onClick={() => invoke(() => void pasteFromClipboard('rows'))} />}
              <ContextMenuItem icon="paste" label={tableActions?.onPasteRows ? 'Paste Cells' : 'Paste'}
                shortcut={tableActions?.onPasteRows ? undefined : 'sys-paste'} disabled={!canEditFocus}
                onClick={() => invoke(() => void pasteFromClipboard('cells'))} />
              <ContextMenuItem icon="data" label={`Paste to ${singleCell ? 'Selected Cells' : plural(selectedCellCount, 'Cell')}`}
                shortcut="grid-paste-fill" disabled={singleCell} onClick={() => invoke(() => void pasteFromClipboard('fill'))} />
            </ContextSubmenu>
          )}
          {showRowActions && <>
            <div className="conn-menu-separator" role="separator" />
            {tableActions?.onAddRow && <ContextMenuItem icon="create"
              label={tableActions.structureLabel ? `New ${tableActions.structureLabel}` : 'Add Row'}
              shortcut={tableActions.structureLabel ? undefined : 'grid-add-row'} onClick={() => invoke(tableActions.onAddRow!)} />}
            {tableActions?.onDuplicateRows && (!tableActions.structureLabel || selectedRows.length > 0) && (
              <ContextMenuItem icon="clone" label={tableActions.structureLabel ? 'Duplicate' : `Duplicate ${selectedRows.length ? plural(selectedRows.length, 'Row') : 'Rows'}`}
                shortcut={tableActions.structureLabel ? undefined : 'grid-duplicate-rows'} disabled={!selectedRows.length}
                onClick={() => invoke(() => tableActions.onDuplicateRows!(selectedRows))} />
            )}
          </>}
          {tableActions?.onQuickFilter && (
            <>
              <div className="conn-menu-separator" role="separator" />
              <ContextSubmenu label="Quick Filter" icon={<ContextMenuIcon name="filter" />} disabled={!sel} fitContent>
                {QUICK_FILTER_OPS.map((o) => (
                  <ContextMenuItem key={o.op} icon="filter"
                    label={sel ? `${columns[sel.c].name} ${o.label}${o.needsValue ? ` ${JSON.stringify(cellToText(rows[sel.r]?.[sel.c] ?? null, 'NULL'))}` : ''}` : o.label}
                    onClick={() => invoke(() => quickFilter(o.op))} />
                ))}
              </ContextSubmenu>
            </>
          )}
          {menu.suggestion && <ContextMenuItem icon="create" label="Add to Suggestion" disabled={menu.suggestion.value === null}
            onClick={() => invoke(() => saveCellSuggestion(menu.suggestion!))} />}
          {(tableActions?.onImport || onExportPage) && <div className="conn-menu-separator" role="separator" />}
          {tableActions?.onImport && (
            <ContextSubmenu label="Import" icon={<ContextMenuIcon name="import" />}>
              <ContextMenuItem icon="file" label="From CSV…" onClick={() => invoke(() => tableActions.onImport!('csv'))} />
              <ContextMenuItem icon="file" label="From JSON…" onClick={() => invoke(() => tableActions.onImport!('json'))} />
              <ContextMenuItem icon="sql" label="From SQL Dump…" onClick={() => invoke(() => tableActions.onImport!('sql'))} />
            </ContextSubmenu>
          )}
          {onExportPage && <ContextMenuItem icon="export" label="Export current page…" onClick={() => invoke(onExportPage)} />}
          {tableActions?.onDeleteRows && (
            <>
              <div className="conn-menu-separator" role="separator" />
              <ContextMenuItem icon="delete" destructive disabled={!selectedRows.length}
                label={tableActions.structureLabel ? 'Drop / Delete' : `Delete ${selectedRows.length ? plural(selectedRows.length, 'Row') : 'Rows'}`}
                shortcut={tableActions.structureLabel ? undefined : 'grid-delete-rows'}
                onClick={() => invoke(() => tableActions.onDeleteRows!(selectedRows))} />
            </>
          )}
          </>}
        </div>
      )}
      {jsonEditor && (
        <Modal title={columns[jsonEditor.c].name} headExtra={<span className="pill">{columns[jsonEditor.c].type}</span>}
          onClose={() => { setJsonEditor(null); setJsonError(null); }}
          footer={<>
            <span className="muted small"><AppMessage id="dataGrid.applyStagesTheChangeSaveWritesItTo" /></span>
            <span className="spacer" />
            <button className="btn" onClick={() => setJsonEditor(null)}><UiLabel>Cancel</UiLabel></button>
            <button className="btn primary" disabled={!editing?.canEdit(jsonEditor.r, jsonEditor.c)} onClick={() => {
              if (!jsonEditor.isNull) {
                try { JSON.parse(jsonEditor.text); }
                catch (error) { setJsonError(error instanceof Error ? error.message : 'Enter valid JSON.'); return; }
              }
              editing?.change(jsonEditor.r, jsonEditor.c, jsonEditor.isNull ? null : jsonEditor.text);
              setJsonEditor(null);
              setJsonError(null);
            }}><UiLabel>Apply</UiLabel></button>
          </>}>
          {editing?.nullable(jsonEditor.c) && <label className="json-cell-null">
            <input type="checkbox" checked={jsonEditor.isNull} onChange={(event) => {
              setJsonEditor({ ...jsonEditor, isNull: event.target.checked }); setJsonError(null);
            }} />SQL NULL
          </label>}
          <TextEditor className="json-cell-input" autoFocus label={`Edit JSON ${columns[jsonEditor.c].name}`}
            invalid={!!jsonError} describedBy={jsonError ? 'json-cell-error' : undefined}
            disabled={jsonEditor.isNull || !editing?.canEdit(jsonEditor.r, jsonEditor.c)} value={jsonEditor.text}
            initialSelection={jsonEditor.typed ? 'end' : 'start'}
            onChange={(text) => { setJsonEditor({ ...jsonEditor, text, isNull: false }); setJsonError(null); }} />
          {jsonError && <p id="json-cell-error" role="alert" className="json-cell-error"><UiLabel>{jsonError}</UiLabel></p>}
        </Modal>
      )}

      {viewer && (
        <Modal title={`${viewer.col.name}`} headExtra={<span className="pill">{viewer.col.type}</span>} onClose={() => setViewer(null)} narrow>
          {viewer.expression ? <div className="grid-default">{viewer.expression} — assigned by the database on Save.</div> : viewer.value === null ? (
            <div className="null" style={{ fontSize: 13 }}>
              NULL — no value (different from an empty string)
            </div>
          ) : viewer.value === '' ? (
            <div className="muted">Empty string ('')</div>
          ) : (
            <pre className="sql" style={{ maxHeight: 420 }}>
              {prettyValue(viewer.value)}
            </pre>
          )}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn small" disabled={!!viewer.expression} onClick={() => void navigator.clipboard.writeText(cellToText(viewer.value, 'NULL'))}>
              <UiLabel>Copy</UiLabel>
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function prettyValue(c: Cell): string {
  const s = cellToText(c);
  // Skip pretty-printing when it could round long numbers.
  if (typeof c === 'string' && /^[[{]/.test(c.trim()) && !/\d{16,}/.test(c)) {
    try {
      return JSON.stringify(JSON.parse(c), null, 2);
    } catch {
      return s;
    }
  }
  return s;
}
