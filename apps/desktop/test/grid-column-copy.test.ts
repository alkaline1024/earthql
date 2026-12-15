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
  label?: string;
  onClick?: () => void;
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
