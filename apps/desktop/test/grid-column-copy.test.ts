import { afterEach, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';

const hooks = vi.hoisted(() => ({ values: [] as unknown[], index: 0 }));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const index = hooks.index++;
      if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks.values[index], (value: unknown) => {
        hooks.values[index] = typeof value === 'function' ? value(hooks.values[index]) : value;
      }];
    },
    useRef: (initial: unknown) => ({ current: initial }),
    useMemo: (create: () => unknown) => create(),
    useEffect: () => {},
    useLayoutEffect: () => {},
  };
});
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: () => ({ getTotalSize: () => 0, getVirtualItems: () => [] }),
}));
vi.mock('../src/renderer/src/components/Shortcut', () => ({
  useShortcuts: () => ({ overrides: {}, aria: () => undefined, hint: (text: string) => text }),
  Kbd: () => null,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/renderer/src/store', () => ({
  useApp: (select: (state: { toast: typeof toast }) => unknown) => select({ toast }),
}));
vi.mock('../src/renderer/src/api', () => ({
  api: {}, uid: () => 'fixture', errorInfo: vi.fn(),
}));

import { DataGrid, DataGridContent } from '../src/renderer/src/components/DataGrid';

type ElementProps = {
  children?: ReactNode;
  className?: string;
  role?: string;
  disabled?: boolean;
  label?: string;
  'aria-label'?: string;
  onClick?: (event?: { stopPropagation(): void; currentTarget: { getBoundingClientRect(): { left: number; bottom: number } } }) => void;
  onContextMenu?: (event: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => void;
};

function find(node: ReactNode, predicate: (element: ReactElement<ElementProps>) => boolean): ReactElement<ElementProps> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const result = find(child, predicate);
      if (result) return result;
    }
  } else if (isValidElement<ElementProps>(node)) {
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  return undefined;
}

afterEach(() => {
  hooks.values = [];
  hooks.index = 0;
  toast.mockReset();
  vi.unstubAllGlobals();
});

it('copies the right-clicked column name and reports clipboard errors even with no rows', async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
  const render = () => {
    hooks.index = 0;
    return DataGridContent({ columns: [{ name: 'ลูกค้า id', type: 'text', kind: 'text' }], rows: [] });
  };
  const header = find(render(), (element) => element.props.className === 'ghead' && !!element.props.onContextMenu);
  expect(header).toBeDefined();
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 20, clientY: 30 };
  header?.props.onContextMenu?.(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  const menu = find(render(), (element) => element.props.role === 'menu');
  expect(menu?.props).toMatchObject({ 'aria-label': 'Column actions' });
  find(menu, (element) => element.props.label === 'Copy name')?.props.onClick?.();
  expect(writeText).toHaveBeenCalledWith('ลูกค้า id');
  header?.props.onContextMenu?.(event);
  find(render(), (element) => element.props.label === 'Copy name')?.props.onClick?.();
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Clipboard: denied'));
});

it('offers filter, fit and explicit sort actions for the chosen header', () => {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
  const onFilterColumn = vi.fn();
  const onSetSort = vi.fn();
  const render = () => {
    hooks.index = 0;
    return DataGridContent({
      columns: [{ name: 'customer', type: 'text', kind: 'text' }],
      rows: [['Example']], sort: { column: 'customer', dir: 'asc' }, onFilterColumn, onSetSort,
    });
  };
  const open = () => {
    find(render(), (element) => element.props.className?.startsWith('ghead') === true && !!element.props.onContextMenu)
      ?.props.onContextMenu?.({ preventDefault() {}, stopPropagation() {}, clientX: 1, clientY: 2 });
  };
  const choose = (label: string) => {
    open();
    const item = find(render(), (element) => element.props.label === label);
    expect(item).toBeDefined();
    item?.props.onClick?.();
  };
  choose('Filter with column');
  expect(onFilterColumn).toHaveBeenCalledWith('customer');
  choose('Expand columns to fit the content');
  choose('Sort Ascending');
  choose('Sort Descending');
  choose('Remove sort');
  expect(onSetSort.mock.calls).toEqual([
    [{ column: 'customer', dir: 'asc' }],
    [{ column: 'customer', dir: 'desc' }],
    [undefined],
  ]);
});

it('opens saved suggestions directly from configured headers and from any column menu', () => {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
  const onColumnSuggestions = vi.fn();
  const onSort = vi.fn();
  const render = () => {
    hooks.index = 0;
    return DataGridContent({
      columns: [{ name: 'company_code', type: 'text', kind: 'text' }, { name: 'status', type: 'text', kind: 'text' }],
      rows: [], onSort, onColumnSuggestions, hasColumnSuggestions: (column) => column === 'company_code',
    });
  };
  const tree = render();
  const button = find(tree, (element) => element.props['aria-label'] === 'Filter company_code by saved suggestions');
  expect(button).toBeDefined();
  expect(find(tree, (element) => element.props['aria-label'] === 'Filter status by saved suggestions')).toBeUndefined();
  const stopPropagation = vi.fn();
  button?.props.onClick?.({ stopPropagation, currentTarget: { getBoundingClientRect: () => ({ left: 1, bottom: 2 }) } });
  expect(stopPropagation).toHaveBeenCalledOnce();
  expect(onColumnSuggestions).toHaveBeenCalledWith('company_code');
  expect(onSort).not.toHaveBeenCalled();
  const header = find(tree, (element) => element.props.className?.startsWith('ghead') === true &&
    !!find(element.props.children, (child) => child.props.children === 'status'));
  header?.props.onContextMenu?.({ preventDefault() {}, stopPropagation() {}, clientX: 1, clientY: 2 });
  const menu = find(render(), (element) => element.props.label === 'Column Suggestion…');
  expect(menu).toBeDefined();
  menu?.props.onClick?.();
  expect(onColumnSuggestions).toHaveBeenLastCalledWith('status');
});

it('adds the right-clicked cell value to local suggestions and avoids duplicates', () => {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
  const storageKey = 'earthql.columnSuggestions';
  const storage = new Map([[storageKey, JSON.stringify([{ column: 'Company_Code', values: ['DUYTAN'] }])]]);
  const setItem = vi.fn((key: string, value: string) => { storage.set(key, value); });
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem });
  const render = () => {
    hooks.index = 0;
    return DataGridContent({
      columns: [{ name: 'company_code', type: 'text', kind: 'text' }],
      rows: [['BATICO'], [''], [null], [{ $binary: 'ab', bytes: 1, truncated: false }]], expandRows: true,
      enableCellSuggestions: true,
    });
  };
  const open = (text: string) => {
    const cell = find(render(), (element) => element.props.className?.startsWith('gcell') === true &&
      !!element.props.onContextMenu && !!find(element.props.children, (child) => child.props.children === text));
    expect(cell).toBeDefined();
    cell?.props.onContextMenu?.({ preventDefault() {}, stopPropagation() {}, clientX: 1, clientY: 2 });
    const action = find(render(), (element) => element.props.label === 'Add to Suggestion');
    expect(action).toBeDefined();
    return action;
  };
  open('BATICO')?.props.onClick?.();
  expect(JSON.parse(storage.get(storageKey)!)).toEqual([{ column: 'Company_Code', values: ['DUYTAN', 'BATICO'] }]);
  expect(toast).toHaveBeenCalledWith('ok', { id: 'notification.suggestionAdded', values: { column: 'company_code' } });
  open('BATICO')?.props.onClick?.();
  expect(setItem).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenLastCalledWith('info', { id: 'notification.suggestionExists', values: { column: 'company_code' } });
  open('(empty)')?.props.onClick?.();
  expect(JSON.parse(storage.get(storageKey)!)[0].values).toEqual(['DUYTAN', 'BATICO', '']);
  expect(open('NULL')?.props.disabled).toBe(true);
  expect(open('0xab (1 B)')?.props.disabled).toBe(true);
  expect(setItem).toHaveBeenCalledTimes(2);
  setItem.mockImplementationOnce(() => { throw new Error('Quota exceeded'); });
  storage.set(storageKey, '[]');
  open('BATICO')?.props.onClick?.();
  expect(toast).toHaveBeenLastCalledWith('error', { id: 'notification.suggestionSaveError', values: { detail: 'Quota exceeded' } });
  expect(storage.get(storageKey)).toBe('[]');
});

it('opens a single foreign key directly and lets the user choose between multiple references', () => {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
  const owner = { label: 'Open owners · id = 7', open: vi.fn() };
  const customer = { label: 'Open customers · owner_id = 7', open: vi.fn() };
  const render = () => {
    hooks.index = 0;
    return DataGridContent({
      columns: [{ name: 'owner_id', type: 'int', kind: 'number' }],
      rows: [[7], [7], [null]], expandRows: true,
      cellLinks: (row) => row === 0 ? [owner] : row === 1 ? [owner, customer] : [],
    });
  };
  const click = { stopPropagation: vi.fn(), currentTarget: { getBoundingClientRect: () => ({ left: 20, bottom: 40 }) } };
  const single = find(render(), (element) => element.props.className === 'grid-foreign-link' &&
    element.props['aria-label'] === owner.label);
  expect(single).toBeDefined();
  single?.props.onClick?.(click);
  expect(owner.open).toHaveBeenCalledOnce();
  expect(find(render(), (element) => element.props.role === 'menu')).toBeUndefined();

  const openReferences = () => find(render(), (element) => element.props.className === 'grid-foreign-link' &&
    element.props['aria-label'] === 'Open foreign key references')?.props.onClick?.(click);
  openReferences();
  const menu = find(render(), (element) => element.props.role === 'menu');
  expect(menu?.props).toMatchObject({ 'aria-label': 'Foreign key references' });
  expect(owner.open).toHaveBeenCalledOnce();
  expect(customer.open).not.toHaveBeenCalled();
  find(menu, (element) => element.props.label === customer.label)?.props.onClick?.();
  expect(customer.open).toHaveBeenCalledOnce();
  expect(find(render(), (element) => element.props.role === 'menu')).toBeUndefined();
  openReferences();
  find(render(), (element) => element.props.label === owner.label)?.props.onClick?.();
  expect(owner.open).toHaveBeenCalledTimes(2);
});

it('projects reordered and hidden columns while preserving editing and paste mappings', () => {
  const change = vi.fn();
  const onPasteRows = vi.fn();
  const columns = ['a', 'b', 'c'].map((name) => ({ name, type: 'text', kind: 'text' as const }));
  const props = {
    columns, rows: [['A', 'B', 'C']],
    editing: { canEdit: () => true, nullable: () => true, changed: () => false, change },
    tableActions: { onPasteRows },
  };
  const render = () => { hooks.index = 0; return DataGrid(props); };
  let grid = render();
  grid.props.onMoveColumn(2, 0);
  grid = render();
  expect(grid.props.columns.map(({ name }) => name)).toEqual(['c', 'a', 'b']);
  expect(grid.props.rows).toEqual([['C', 'A', 'B']]);
  grid.props.editing!.change(0, 0, 'changed');
  expect(change).toHaveBeenCalledWith(0, 2, 'changed', undefined);
  grid.props.onHideColumn(1);
  grid = render();
  expect(grid.props.columns.map(({ name }) => name)).toEqual(['c', 'b']);
  grid.props.tableActions!.onPasteRows!({ rows: [['one', 'two']] });
  expect(onPasteRows).toHaveBeenCalledWith({ columns: ['c', 'b'], rows: [['one', 'two']] });
  grid.props.onResetColumnPositions();
  grid = render();
  expect(grid.props.columns.map(({ name }) => name)).toEqual(['b', 'c']);
  grid.props.onShowAllColumns();
  expect(render().props.columns.map(({ name }) => name)).toEqual(['a', 'b', 'c']);
});

it('adds and updates multi-column sorting without changing its precedence', () => {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
  const onSetSort = vi.fn();
  const render = () => {
    hooks.index = 0;
    return DataGridContent({
      columns: [{ name: 'b', type: 'text', kind: 'text' }], rows: [],
      sort: { column: 'a', dir: 'asc', then: [{ column: 'b', dir: 'asc' }] }, onSetSort,
    });
  };
  find(render(), (element) => element.props.className === 'ghead' && !!element.props.onContextMenu)
    ?.props.onContextMenu?.({ preventDefault() {}, stopPropagation() {}, clientX: 1, clientY: 2 });
  const submenu = find(render(), (element) => element.props.label === 'Sort multiple Columns');
  find(submenu, (element) => element.props.label === 'Descending')?.props.onClick?.();
  expect(onSetSort).toHaveBeenCalledWith({ column: 'a', dir: 'asc', then: [{ column: 'b', dir: 'desc' }] });
});
