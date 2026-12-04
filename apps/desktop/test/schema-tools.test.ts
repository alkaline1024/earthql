import { describe, expect, it, vi } from 'vitest';
import { createElement, createRef } from 'react';
import { createPortal } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TableStructure, TreeNode } from '@earthql/core';
import { postgresDriver } from '@earthql/driver-postgres';
import { mysqlDriver } from '@earthql/driver-mysql';
import { mssqlDriver } from '@earthql/driver-mssql';
import { databricksDriver } from '@earthql/driver-databricks';
import { readSchema, schemaDiagram, schemaObjectKey } from '../src/renderer/src/schema-tools';
import { tableGroupContainer, tableGroupParent } from '../src/renderer/src/table-groups';
import { anchorRoute, columnAnchor, diagramCardHeight, diagramColumns, diagramFit, diagramWheelZoom, diagramZoomPan, ER_GRID_SIZE,
  initialDiagramPositions, insertRouteSegment, moveRoutePoint, moveRouteSegment, relationshipRoute, routeSegmentDirection } from '../src/renderer/src/er-diagram';
import { ErDiagram } from '../src/renderer/src/components/ErDiagram';
import { SchemaTools } from '../src/renderer/src/components/SchemaTools';

vi.mock('../src/renderer/src/api', () => ({ api: {}, errorInfo: (error: Error) => ({ message: error.message }) }));
vi.mock('../src/renderer/src/store', () => ({ useApp: () => undefined }));
vi.mock('react-dom', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: vi.fn((children) => children),
}));

const parent: TreeNode = { kind: 'schema', name: 'sales', path: { database: 'db' }, hasChildren: true };
const table = (name: string): TableStructure => ({
  object: { database: 'db', schema: 'sales', name }, kind: 'table',
  columns: [{ name: 'id', ordinal: 1, type: 'integer', nullable: false, defaultValue: null, isPrimaryKey: true, kind: 'number' }],
  columnsStatus: { state: 'ok' }, indexes: [], indexesStatus: { state: 'empty' }, constraints: [], constraintsStatus: { state: 'empty' },
});

describe('schema tools', () => {
  it('changes wheel zoom in 5% steps without exceeding the supported range', () => {
    expect(diagramWheelZoom(100, -100)).toBe(105);
    expect(diagramWheelZoom(105, 2)).toBe(100);
    expect(diagramWheelZoom(100, 0)).toBe(100);
    expect(diagramWheelZoom(50, 1)).toBe(45);
    expect(diagramWheelZoom(0.01, 1)).toBe(0.01);
    expect(diagramWheelZoom(0.001, 1)).toBe(0.001);
    expect(diagramWheelZoom(200, -1)).toBe(200);
  });

  it('keeps the point under the cursor fixed when zooming even beyond the original canvas', () => {
    const pan = { x: -250, y: 120 };
    const anchor = { x: 400, y: 200 };
    const next = diagramZoomPan(pan, 1, 0.5, anchor);
    expect(next).toEqual({ x: 75, y: 160 });
    expect(diagramZoomPan(next, 0.5, 1, anchor)).toEqual(pan);
    expect(diagramZoomPan({ x: 0, y: 0 }, 1, 0.5, anchor)).toEqual({ x: 200, y: 100 });
  });

  it('opens full-window with a control to return to the smaller view', () => {
    const html = renderToStaticMarkup(createElement(SchemaTools, {
      profileId: 'test', initialTables: [{ database: 'db', schema: 'sales', name: 'orders' }], onClose: vi.fn(),
    }));
    expect(html).toContain('er-diagram-fullscreen');
    expect(html).toContain('aria-label="Open diagram in separate window"');
    expect(html).toMatch(/<button[^>]*class="[^"]*no-drag[^"]*er-diagram-fullscreen-toggle[^"]*"[^>]*aria-label="Exit full window"/);
    expect(html).toContain('aria-label="Diagram menus"');
    expect(html).toMatch(/aria-label="Source &amp; scan"[^>]*aria-expanded="true"/);
    for (const label of ['Tables', 'Diagram information', 'Export']) {
      expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*aria-label="${label}"[^>]*aria-expanded="false"`));
    }
    expect(html.indexOf('class="er-diagram-menu"')).toBeLessThan(html.indexOf('class="er-diagram-sidebar-shell"'));
    expect(html).toContain('aria-label="Resize diagram sidebar"');
    expect(html).toContain('aria-label="Hide diagram sidebar"');
  });

  it('restores diagram layout and selection in a separate window without rescanning', () => {
    const orders = table('orders');
    const layout = { positions: { [schemaObjectKey(orders.object)]: { x: -40, y: 120 } }, offsets: {}, expanded: [],
      zoomPercent: 75, pan: { x: 90, y: -30 } };
    const restored = { profileId: 'test', source: null, result: { objects: [orders], errors: [] },
      selected: [schemaObjectKey(orders.object)], panel: 'tables' as const, sidebarWidth: 410, stopped: false, error: '', layout };
    const html = renderToStaticMarkup(createElement(SchemaTools, { profileId: 'test', initialTables: [orders.object], restored, onClose: vi.fn() }));
    expect(html).toContain('style="width:410px"');
    expect(html).toContain('translate(90, -30) scale(0.75)');
    expect(html).toContain('translate(-40, 120)');
    expect(html).toContain('75%');
    expect(html).not.toContain('aria-label="Open diagram in separate window"');
  });

  it.each([
    ['PostgreSQL', { database: 'db', schema: 'sales', name: 'Orders' }, ' SALES.ord '],
    ['MySQL', { database: 'sales', name: 'Orders' }, ' SALES.ord '],
    ['SQL Server', { database: 'db', schema: 'sales', name: 'Orders' }, ' SALES.ord '],
    ['Databricks', { catalog: 'db', schema: 'sales', name: 'Orders' }, ' SALES.ord '],
  ])('filters %s tables by case-insensitive path without changing the diagram selection', (_driver, path, search) => {
    const orders = { ...table('Orders'), object: path };
    const customers = { ...table('Customers'), object: { ...path, name: 'Customers' } };
    const view = { ...table('OrderView'), object: { ...path, name: 'OrderView' }, kind: 'view' as const };
    const restored = { profileId: 'test', source: null, result: { objects: [orders, customers, view], errors: [] },
      selected: [schemaObjectKey(customers.object)], tableSearch: search, panel: 'tables' as const, sidebarWidth: 320, stopped: false, error: '' };
    const html = renderToStaticMarkup(createElement(SchemaTools, { profileId: 'test', restored, onClose: vi.fn() }));
    const list = html.split('class="er-diagram-table-list"')[1].split('</div>')[0];
    expect(list).toContain('Orders');
    expect(list).not.toContain('Customers');
    expect(list).not.toContain('OrderView');
    expect(html).toContain('1 selected');
    expect(html).toContain('aria-label="Table relationship diagram"');
    expect(html).toContain('Customers');
    expect(html).toContain('Select all and Clear apply to all tables.');
    expect(html).toContain(`value="${search}"`);
  });

  it('shows an empty state for unmatched searches and all tables for a blank search', () => {
    const objects = [table('orders'), table('customers')];
    const base = { profileId: 'test', source: null, result: { objects, errors: [] }, selected: [],
      panel: 'tables' as const, sidebarWidth: 320, stopped: false, error: '' };
    const render = (tableSearch: string) => renderToStaticMarkup(createElement(SchemaTools, {
      profileId: 'test', restored: { ...base, tableSearch }, onClose: vi.fn(),
    }));
    expect(render('unknown')).toContain('No tables match your search.');
    const all = render('  ').split('class="er-diagram-table-list"')[1].split('</div>')[0];
    expect(all).toContain('orders');
    expect(all).toContain('customers');
  });

  it('places the diagram outside the sidebar and underlying draggable title bars', () => {
    const body = {};
    vi.stubGlobal('document', { body });
    try {
      renderToStaticMarkup(createElement(SchemaTools, {
        profileId: 'test', initialTables: [{ database: 'db', schema: 'sales', name: 'orders' }], onClose: vi.fn(),
      }));
      expect(createPortal).toHaveBeenCalledWith(expect.anything(), body);
    } finally {
      vi.unstubAllGlobals();
      vi.mocked(createPortal).mockClear();
    }
  });

  it('reports inaccessible table metadata and stops a cancelled scan', async () => {
    let cancel = false;
    const progress = vi.fn();
    const result = await readSchema({ parent,
      children: async () => ['orders', 'secret'].map((name) => ({ kind: 'table', name, path: { database: 'db', schema: 'sales', name }, hasChildren: false })),
      structure: async (path) => { if (path.name === 'secret') throw new Error('denied'); return table(path.name); },
      errorMessage: (error) => String(error), cancelled: () => cancel, progress });
    expect(result.objects.map((object) => object.object.name)).toEqual(['orders']);
    expect(result.errors[0]).toContain('denied');
    cancel = true;
    expect((await readSchema({ parent, children: async () => [{ kind: 'table', name: 'orders', path: { name: 'orders' }, hasChildren: false }],
      structure: vi.fn(), errorMessage: String, cancelled: () => cancel, progress })).objects).toEqual([]);
  });

  it('includes external targets and relationship columns in diagrams', () => {
    const orders = table('orders');
    orders.constraints = [{ name: 'fk_customer', type: 'FOREIGN KEY', columns: ['customer_id'],
      foreignTarget: { object: { database: 'db', schema: 'crm', name: 'customers' }, columns: ['id'] } }];
    const result = schemaDiagram({ objects: [orders], errors: [] });
    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[1]).toMatchObject({ external: true, path: { name: 'customers' } });
    expect(result.edges[0].label).toContain('customer_id → id');
    expect(result.edges[0]).toMatchObject({ sourceColumns: ['customer_id'], targetColumns: ['id'] });
  });

  it('reports foreign keys whose targets or column pairs are unavailable', async () => {
    const orders = table('orders');
    orders.constraints = [
      { name: 'informational_fk', type: 'FOREIGN KEY (informational)', columns: ['id'] },
      { name: 'incomplete_fk', type: 'FOREIGN KEY', columns: ['id', 'tenant'],
        foreignTarget: { object: table('customers').object, columns: ['id'] } },
    ];
    const result = await readSchema({ parent,
      children: async () => [{ kind: 'table', name: 'orders', path: orders.object, hasChildren: false }],
      structure: async () => orders, errorMessage: String, cancelled: () => false, progress: vi.fn(),
    });
    expect(result.errors).toEqual([
      expect.stringContaining('informational_fk: foreign-key target metadata is unavailable'),
      expect.stringContaining('incomplete_fk: foreign-key column metadata is incomplete'),
    ]);
  });

  it('keeps referenced and inferred columns visible when collapsed, including composite relationships', () => {
    const orders = table('orders');
    orders.columns = Array.from({ length: 10 }, (_, index) => ({ ...orders.columns[0], name: `col_${index}` }));
    orders.constraints = [{ name: 'fk_composite', type: 'FOREIGN KEY', columns: ['col_8', 'col_9'],
      foreignTarget: { object: { database: 'db', schema: 'external', name: 'customers' }, columns: ['id', 'tenant'] } }];
    const graph = schemaDiagram({ objects: [orders], errors: [] });
    const collapsed = diagramColumns(graph.nodes[0], graph.edges, false);
    expect(collapsed.columns).toEqual(['col_0', 'col_1', 'col_2', 'col_3', 'col_4', 'col_5', 'col_8', 'col_9']);
    expect(collapsed.hidden).toBe(2);
    expect(diagramColumns(graph.nodes[0], graph.edges, true).columns).toHaveLength(10);
    const external = diagramColumns(graph.nodes[1], graph.edges, false);
    expect(external.columns).toEqual(['id', 'tenant']);
    expect([...external.inferred]).toEqual(['id', 'tenant']);
    const html = renderToStaticMarkup(createElement(ErDiagram, {
      snapshot: { objects: [orders], errors: [] }, selected: new Set([schemaObjectKey(orders.object)]),
      svg: createRef<SVGSVGElement>(), content: createRef<SVGGElement>(),
    }));
    expect(html).toContain('… 2 more');
    expect(html).toContain('col_8');
    expect(html).toContain('tenant');
    expect(html.match(/class="er-diagram-link-line"/g)).toHaveLength(2);
    expect(html).toContain('markerWidth="5"');
    expect(html).toContain('fill="var(--text-3)"');
    expect(html).toContain('fill="var(--primary)"');
    expect(html.match(/marker-end="url\(#[^"]+-normal\)"/g)).toHaveLength(2);
    expect(html).toContain('From relationship metadata');
    expect(html).toContain('aria-label="Zoom in"');
    expect(html).toContain('aria-label="Zoom out"');
    expect(html).toContain('aria-label="Reset zoom"');
    expect(html).toContain('aria-label="Fit diagram in view"');
    expect(html).toContain('aria-label="Pan mode"');
    expect(html).not.toContain('aria-label="Pan left"');
    expect(html).not.toContain('er-diagram-link-handle');
  });

  it('only shows relationship editing controls for the selected link', () => {
    const orders = table('orders'), customers = table('customers');
    orders.constraints = [{ name: 'fk_customer', type: 'FOREIGN KEY', columns: ['id'],
      foreignTarget: { object: customers.object, columns: ['id'] } }];
    const snapshot = { objects: [orders, customers], errors: [] };
    const selected = new Set([schemaObjectKey(orders.object)]);
    const link = JSON.stringify([schemaDiagram(snapshot, selected).edges[0].key, 0]);
    const html = renderToStaticMarkup(createElement(ErDiagram, {
      snapshot, selected, svg: createRef<SVGSVGElement>(), content: createRef<SVGGElement>(),
      initialLayout: { positions: {}, offsets: {}, expanded: [], zoomPercent: 100, pan: { x: 0, y: 80 }, selectedLink: link,
        routes: { [link]: [{ x: 292, y: 97.5 }, { x: 320, y: 97.5 }, { x: 320, y: 160 },
          { x: 360, y: 160 }, { x: 360, y: 97.5 }, { x: 392, y: 97.5 }] } },
    }));
    const handles = html.match(/<circle class="er-diagram-link-handle"[^>]+>/g);
    expect(handles).toHaveLength(5);
    expect(handles?.map((handle) => [handle.match(/cx="([^"]+)"/)?.[1], handle.match(/cy="([^"]+)"/)?.[1],
      handle.match(/cursor:([^;"]+)/)?.[1]])).toEqual([
      ['306', '97.5', 'ns-resize'], ['320', '128.75', 'ew-resize'], ['340', '160', 'ns-resize'],
      ['360', '128.75', 'ew-resize'], ['376', '97.5', 'ns-resize'],
    ]);
    expect(html).toContain('320 152');
    expect(html).toContain('aria-label="Reset relationship points"');
  });

  it('draws the selected relationship above other relationships', () => {
    const orders = table('orders'), customers = table('customers');
    orders.constraints = ['first', 'second'].map((name) => ({ name, type: 'FOREIGN KEY', columns: ['id'],
      foreignTarget: { object: customers.object, columns: ['id'] } }));
    const snapshot = { objects: [orders, customers], errors: [] };
    const selected = new Set([schemaObjectKey(orders.object)]);
    const link = JSON.stringify([schemaDiagram(snapshot, selected).edges[0].key, 0]);
    const html = renderToStaticMarkup(createElement(ErDiagram, {
      snapshot, selected, svg: createRef<SVGSVGElement>(), content: createRef<SVGGElement>(),
      initialLayout: { positions: {}, offsets: {}, expanded: [], zoomPercent: 100, pan: { x: 0, y: 80 }, selectedLink: link },
    }));
    expect(html.indexOf('<title>second:')).toBeLessThan(html.indexOf('<title>first:'));
    expect(html).toContain('class="er-diagram-link selected"');
    expect(html).toMatch(/class="er-diagram-link selected"[^]*?<path class="er-diagram-link-line"[^>]+marker-end="url\(#[^"]+-active\)"/);
  });

  it('restores table appearance and individual relationship colors without changing schema identities', () => {
    const orders = table('orders'), customers = table('customers');
    orders.constraints = [{ name: 'fk_customer', type: 'FOREIGN KEY', columns: ['id'],
      foreignTarget: { object: customers.object, columns: ['id'] } }];
    const snapshot = { objects: [orders, customers], errors: [] };
    const orderKey = schemaObjectKey(orders.object);
    const selected = new Set([orderKey]);
    const link = JSON.stringify([schemaDiagram(snapshot, selected).edges[0].key, 0]);
    const html = renderToStaticMarkup(createElement(ErDiagram, {
      snapshot, selected, svg: createRef<SVGSVGElement>(), content: createRef<SVGGElement>(),
      initialLayout: { positions: {}, offsets: {}, expanded: [], zoomPercent: 100, pan: { x: 0, y: 80 },
        tableAppearance: { [orderKey]: { name: 'Sales orders', color: '#e5484d' } }, linkColors: { [link]: '#1f8aad' } },
    }));
    expect(html).toContain('>Sales orders</text>');
    expect(html).toContain('stroke:#e5484d');
    expect(html).toContain('fill="#1f8aad"');
    expect(html).toMatch(/marker-end="url\(#[^"]+-color-0\)"/);
    expect(html).toContain('Settings for table orders');
    expect(html).not.toContain('Settings for relationship fk_customer');
    expect(html).toContain('<title>Primary key</title>');
    expect(html).toContain('<title>Foreign key</title>');
    expect(orders.object.name).toBe('orders');
  });

  it('uses simple default orthogonal routes without unnecessary bends on either side', () => {
    const left = { x: 292, y: 97.5 }, right = { x: 392, y: 157.5 };
    const expected = [left, { x: 340, y: 97.5 }, { x: 340, y: 157.5 }, right];
    expect(relationshipRoute(left, right, 'right', 'left').points).toEqual(expected);
    expect(relationshipRoute(right, left, 'left', 'right').points).toEqual([...expected].reverse());
    const near = { x: 299, y: 157.5 };
    expect(relationshipRoute(left, near, 'right', 'left').points).toEqual([
      left, { x: 295.5, y: 97.5 }, { x: 295.5, y: 157.5 }, near,
    ]);
    expect(relationshipRoute(left, { x: 392, y: 97.5 }, 'right', 'left').points)
      .toEqual([left, { x: 392, y: 97.5 }]);
    expect(relationshipRoute({ x: 300, y: 100 }, { x: 300, y: 200 }, 'right', 'right').points)
      .toEqual([{ x: 300, y: 100 }, { x: 380, y: 100 }, { x: 380, y: 200 }, { x: 300, y: 200 }]);
    expect(relationshipRoute({ x: 300, y: 100 }, { x: 300, y: 200 }, 'left', 'left').points)
      .toEqual([{ x: 300, y: 100 }, { x: 220, y: 100 }, { x: 220, y: 200 }, { x: 300, y: 200 }]);
    const self = relationshipRoute(left, left, 'right', 'right');
    expect(self.points.length).toBeGreaterThan(4);
    expect(self.path).not.toContain('NaN');
  });

  it('anchors orthogonal lines to columns and snaps rounded bends to the grid', () => {
    const source = columnAnchor({ x: 42, y: 30 }, ['id', 'customer'], 'customer', 'right');
    const target = columnAnchor({ x: 400, y: 120 }, ['id'], 'id', 'left');
    expect(source).toEqual({ x: 292, y: 112.5 });
    expect(target).toEqual({ x: 400, y: 175.5 });
    const route = relationshipRoute(source, target, 'right', 'left');
    expect(route.midpoint.x % ER_GRID_SIZE).toBe(0);
    expect(route.midpoint.y % ER_GRID_SIZE).toBe(0);
    expect(route.points[0]).toEqual(source);
    expect(route.points.at(-1)).toEqual(target);
    route.points.slice(1).forEach((point, index) =>
      expect(point.x === route.points[index].x || point.y === route.points[index].y).toBe(true));
    expect(route.path).toContain(' Q ');
    expect(route.path).not.toContain(' C ');
    const moved = relationshipRoute(source, target, 'right', 'left', { x: 30, y: 50 });
    expect(moved.midpoint.x % ER_GRID_SIZE).toBe(0);
    expect(moved.midpoint.y % ER_GRID_SIZE).toBe(0);
    expect(moved.path).not.toEqual(route.path);
    const loop = relationshipRoute(source, source, 'right', 'right');
    expect(loop.midpoint.y).toBeLessThan(source.y);
    expect(loop.path).not.toContain('NaN');
    const negative = relationshipRoute({ x: -200, y: -120 }, { x: -80, y: -40 }, 'right', 'left');
    expect(negative.midpoint.x).toBe(-140);
    expect(negative.midpoint.y).toBe(-80);
    const tall = diagramCardHeight(15, true);
    const positions = initialDiagramPositions([tall, 100, 100, 100], [420, 250, 250, 250]);
    expect(positions[3].y).toBeGreaterThan(positions[0].y + tall);
    const wideCardAnchor = columnAnchor(positions[0], ['id'], 'id', 'right', 420);
    expect(wideCardAnchor.x).toBe(positions[0].x + 420);
    expect(positions[1].x).toBeGreaterThan(wideCardAnchor.x);
  });

  it('creates bends on a dragged segment, moves existing points, and merges aligned points', () => {
    const original = [{ x: 0, y: 80 }, { x: 200, y: 80 }];
    const inserted = insertRouteSegment(original, 0, { x: 80, y: 80 }, { x: 80, y: 137 });
    expect(inserted).toEqual([{ x: 0, y: 80 }, { x: 80, y: 80 }, { x: 80, y: 140 },
      { x: 100, y: 140 }, { x: 100, y: 80 }, { x: 200, y: 80 }]);
    const moved = moveRoutePoint(inserted, 2, { x: 81, y: 158 });
    expect(moved).toHaveLength(inserted.length);
    expect(moved[2]).toEqual({ x: 80, y: 160 });
    expect(moved[3]).toEqual({ x: 100, y: 160 });
    expect(moveRoutePoint(inserted, 2, { x: 80, y: 80 })).toEqual(original);
    const fractional = insertRouteSegment([{ x: 0, y: 97.5 }, { x: 200, y: 97.5 }], 0,
      { x: 80, y: 97.5 }, { x: 80, y: 160 });
    expect(moveRoutePoint(fractional, 2, { x: 80, y: 100 })).toEqual([{ x: 0, y: 97.5 }, { x: 200, y: 97.5 }]);
    expect(insertRouteSegment(original, 0, { x: 80, y: 80 }, { x: 80, y: 81 })).toEqual(original);
    const vertical = insertRouteSegment([{ x: 40, y: 0 }, { x: 40, y: 200 }], 0, { x: 40, y: 80 }, { x: 100, y: 80 });
    expect(vertical).toEqual([{ x: 40, y: 0 }, { x: 40, y: 80 }, { x: 100, y: 80 },
      { x: 100, y: 100 }, { x: 40, y: 100 }, { x: 40, y: 200 }]);
    const reanchored = anchorRoute(moved, { x: -40, y: 100 }, { x: 240, y: 120 }, original);
    expect(reanchored[0]).toEqual({ x: -40, y: 100 });
    expect(reanchored.at(-1)).toEqual({ x: 240, y: 120 });
    reanchored.slice(1).forEach((point, index) =>
      expect(point.x === reanchored[index].x || point.y === reanchored[index].y).toBe(true));
  });

  it('moves midpoint handles without adding bends and merges aligned segments', () => {
    const route = [{ x: 0, y: 97.5 }, { x: 80, y: 97.5 }, { x: 80, y: 160 },
      { x: 140, y: 160 }, { x: 140, y: 220 }, { x: 220, y: 220 }];
    const anchor = { x: 110, y: 160 };
    expect(route.map((_, index) => index < route.length - 1 ? routeSegmentDirection(route, index) : null))
      .toEqual(['vertical', 'horizontal', 'vertical', 'horizontal', 'vertical', null]);
    expect(moveRouteSegment(route, 2, { x: 50, y: 19 }, anchor)).toEqual([
      route[0], route[1], { x: 80, y: 180 }, { x: 140, y: 180 }, route[4], route[5],
    ]);
    expect(moveRouteSegment(route, 1, { x: 20, y: 50 }, anchor)).toEqual([
      route[0], { x: 100, y: 97.5 }, { x: 100, y: 160 }, route[3], route[4], route[5],
    ]);
    expect(moveRouteSegment(route, 2, { x: 0, y: -60 }, anchor)).toEqual([
      route[0], { x: 140, y: 97.5 }, route[4], route[5],
    ]);
    expect(moveRouteSegment(route, 2, { x: 40, y: 0 }, anchor)).toEqual(route);
    const fractional = route.map((point) => point.y === 160 ? { ...point, y: 157.5 } : point);
    expect(moveRouteSegment(fractional, 2, { x: 0, y: 1 }, anchor)).toEqual(fractional);

    const straight = [{ x: 0, y: 80 }, { x: 200, y: 80 }];
    expect(routeSegmentDirection(straight, 0)).toBe('vertical');
    expect(moveRouteSegment(straight, 0, { x: 0, y: 60 }, { x: 80, y: 80 }))
      .toEqual(insertRouteSegment(straight, 0, { x: 80, y: 80 }, { x: 80, y: 140 }));
  });

  it('moves terminal handles perpendicular to the segment while keeping column anchors fixed', () => {
    const route = [{ x: 0, y: 97.5 }, { x: 80, y: 97.5 }, { x: 80, y: 160 },
      { x: 140, y: 160 }, { x: 140, y: 220 }, { x: 220, y: 220 }];
    const anchor = { x: 40, y: 97.5 };
    const left = moveRouteSegment(route, 0, { x: 50, y: 20 }, anchor);
    expect(left).toEqual([route[0], { x: 20, y: 97.5 }, { x: 20, y: 120 }, { x: 80, y: 120 }, ...route.slice(2)]);
    const right = moveRouteSegment(route, 4, { x: 50, y: -20 }, anchor);
    expect(right).toEqual([...route.slice(0, 4), { x: 140, y: 200 }, { x: 200, y: 200 }, { x: 200, y: 220 }, route[5]]);
    expect(moveRouteSegment(left, 2, { x: 0, y: -20 }, { x: 50, y: 120 })).toEqual(route);
    expect(moveRouteSegment(route, 0, { x: 50, y: 0 }, anchor)).toEqual(route);

    const vertical = route.map(({ x, y }) => ({ x: y, y: x }));
    expect(routeSegmentDirection(vertical, 0)).toBe('horizontal');
    expect(routeSegmentDirection(vertical, 4)).toBe('horizontal');
    expect(moveRouteSegment(vertical, 0, { x: 20, y: 50 }, { x: 97.5, y: 40 }))
      .toEqual(left.map(({ x, y }) => ({ x: y, y: x })));
    expect(moveRouteSegment(vertical, 4, { x: -20, y: 50 }, { x: 220, y: 180 }))
      .toEqual(right.map(({ x, y }) => ({ x: y, y: x })));
    const reanchored = anchorRoute(moveRouteSegment(vertical, 0, { x: 20, y: 0 }, { x: 97.5, y: 40 }),
      { x: 110, y: -20 }, { x: 240, y: 240 }, vertical);
    reanchored.slice(1).forEach((point, index) =>
      expect(point.x === reanchored[index].x || point.y === reanchored[index].y).toBe(true));
  });

  it('fits all diagram bounds in the viewport, including diagrams requiring zoom below 50%', () => {
    const bounds = { x: -100, y: -50, width: 2000, height: 1000 };
    const fitted = diagramFit(bounds, { width: 400, height: 300 });
    expect(fitted.zoomPercent).toBe(16);
    const scale = fitted.zoomPercent / 100;
    expect(bounds.x * scale + fitted.pan.x).toBeGreaterThanOrEqual(40);
    expect((bounds.x + bounds.width) * scale + fitted.pan.x).toBeLessThanOrEqual(360);
    expect(bounds.y * scale + fitted.pan.y).toBeGreaterThanOrEqual(40);
    expect((bounds.y + bounds.height) * scale + fitted.pan.y).toBeLessThanOrEqual(260);
  });

  it('shows only direct incoming and outgoing relationships for multiple selected tables', () => {
    const orders = table('orders');
    const customers = table('customers');
    const items = table('items');
    const products = table('products');
    const unrelated = table('unrelated');
    const link = (source: TableStructure, target: TableStructure) => {
      source.constraints.push({ name: `fk_${target.object.name}`, type: 'FOREIGN KEY', columns: ['id'],
        foreignTarget: { object: target.object, columns: ['id'] } });
    };
    link(orders, customers);
    link(items, orders);
    link(items, products);
    link(unrelated, products);
    const snapshot = { objects: [orders, customers, items, products, unrelated], errors: [] };
    const one = schemaDiagram(snapshot, new Set([schemaObjectKey(orders.object)]));
    expect(one.nodes.map((node) => node.path.name)).toEqual(['orders', 'customers', 'items']);
    expect(one.edges).toHaveLength(2);
    const two = schemaDiagram(snapshot, new Set([schemaObjectKey(orders.object), schemaObjectKey(products.object)]));
    expect(two.nodes.map((node) => node.path.name)).toEqual(['orders', 'customers', 'items', 'products', 'unrelated']);
    expect(two.edges).toHaveLength(4);
    expect(schemaDiagram(snapshot, new Set()).nodes).toEqual([]);
    expect(schemaDiagram(snapshot, new Set()).edges).toEqual([]);
  });

  it('keeps self-references and selected isolated tables without expanding through neighbours', () => {
    const a = table('a'), b = table('b'), c = table('c'), isolated = table('isolated');
    a.constraints = [
      { name: 'self', type: 'FOREIGN KEY', columns: ['id'], foreignTarget: { object: a.object, columns: ['id'] } },
      { name: 'ab', type: 'FOREIGN KEY', columns: ['id'], foreignTarget: { object: b.object, columns: ['id'] } },
    ];
    b.constraints = [{ name: 'bc', type: 'FOREIGN KEY', columns: ['id'], foreignTarget: { object: c.object, columns: ['id'] } }];
    const result = schemaDiagram({ objects: [a, b, c, isolated], errors: [] },
      new Set([schemaObjectKey(a.object), schemaObjectKey(isolated.object)]));
    expect(result.nodes.map((node) => node.path.name)).toEqual(['a', 'b', 'isolated']);
    expect(result.edges.map((edge) => edge.label.split(':')[0])).toEqual(['self', 'ab']);
  });

  it('distinguishes same-named tables in different schemas and retains external targets', () => {
    const orders = table('orders');
    const sameName = table('orders');
    sameName.object = { ...sameName.object, schema: 'archive' };
    const external = { database: 'db', schema: 'crm', name: 'customers' };
    orders.constraints = [{ name: 'external', type: 'FOREIGN KEY', columns: ['id'], foreignTarget: { object: external, columns: ['id'] } }];
    const result = schemaDiagram({ objects: [orders, sameName], errors: [] }, new Set([schemaObjectKey(orders.object)]));
    expect(result.nodes.map((node) => [node.path.schema, node.path.name, node.external]))
      .toEqual([['sales', 'orders', false], ['crm', 'customers', true]]);
    expect(result.edges).toHaveLength(1);
  });

  const base = { id: 'test', name: 'Test', host: 'localhost', port: 1, database: 'db', user: 'user',
    tls: { mode: 'disable' as const }, env: { name: 'Test', color: '#888' }, createdAt: 0, updatedAt: 0 };
  const connections = [
    { name: 'PostgreSQL', connection: () => postgresDriver.connect({ ...base, driver: 'postgres' }, {}), path: { database: 'db', schema: 'sales' }, parentKind: 'schema' },
    { name: 'MySQL', connection: () => mysqlDriver.connect({ ...base, driver: 'mysql' }, {}), path: { database: 'db' }, parentKind: 'database' },
    { name: 'SQL Server', connection: () => mssqlDriver.connect({ ...base, driver: 'mssql' }, {}), path: { database: 'db', schema: 'sales' }, parentKind: 'schema' },
    { name: 'Databricks', connection: () => databricksDriver.connect({ ...base, driver: 'databricks', httpPath: '/sql', authMode: 'access-token', catalog: 'main', schema: 'sales' }, {}),
      path: { catalog: 'main', schema: 'sales' }, parentKind: 'schema' },
  ];
  it.each(connections)('scans $name table locations and surfaces unavailable relationship metadata', async ({ connection, path, parentKind }) => {
    const location = tableGroupParent(tableGroupContainer(path));
    expect(location).toMatchObject({ kind: parentKind });
    const structure = table('orders');
    structure.object = { ...path, name: 'orders' };
    structure.constraintsStatus = { state: 'unsupported', message: 'Relationships unavailable' };
    const conn = connection();
    const children = vi.spyOn(conn, 'listChildren').mockResolvedValue([{ kind: 'table', name: 'orders', path: structure.object, hasChildren: false }]);
    const getStructure = vi.spyOn(conn, 'getStructure').mockResolvedValue(structure);
    const result = await readSchema({
      parent: location,
      children: (parent) => conn.listChildren(parent),
      structure: (object) => conn.getStructure(object),
      errorMessage: String, cancelled: () => false, progress: vi.fn(),
    });
    expect(children).toHaveBeenCalledWith(location);
    expect(getStructure).toHaveBeenCalledWith(structure.object);
    expect(result.errors).toEqual([expect.stringContaining('Relationships unavailable')]);
    expect(schemaDiagram(result, new Set([schemaObjectKey(structure.object)])).nodes).toHaveLength(1);
    expect(schemaDiagram(result, new Set([schemaObjectKey(structure.object)])).edges).toEqual([]);
    const related = table('related');
    related.object = { ...path, name: 'related' };
    related.constraints = [{ name: 'fk_orders', type: 'FOREIGN KEY', columns: ['id'],
      foreignTarget: { object: structure.object, columns: ['id'] } }];
    children.mockResolvedValueOnce([
      { kind: 'table', name: 'orders', path: structure.object, hasChildren: false },
      { kind: 'table', name: 'related', path: related.object, hasChildren: false },
    ]);
    getStructure.mockImplementation(async (object) => object.name === 'related' ? related : structure);
    const withRelationship = await readSchema({ parent: location, children: (parent) => conn.listChildren(parent),
      structure: (object) => conn.getStructure(object), errorMessage: String, cancelled: () => false, progress: vi.fn() });
    const diagram = schemaDiagram(withRelationship, new Set([schemaObjectKey(structure.object)]));
    expect(diagram.nodes.map((node) => node.path.name)).toEqual(['orders', 'related']);
    expect(diagram.edges).toHaveLength(1);
    getStructure.mockRejectedValueOnce(new Error('permission denied'));
    const denied = await readSchema({ parent: location, children: (parent) => conn.listChildren(parent),
      structure: (object) => conn.getStructure(object), errorMessage: String, cancelled: () => false, progress: vi.fn() });
    expect(denied.errors).toEqual([expect.stringContaining('permission denied')]);
    expect(denied.objects).toEqual([]);
  });
});
