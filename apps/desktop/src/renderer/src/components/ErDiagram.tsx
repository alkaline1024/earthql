import { memo, useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { describePath } from '@earthql/core';
import type { DiagramLayout } from '../../../shared/diagram-window';
import { anchorRoute, columnAnchor, diagramCardHeight, diagramColumns, diagramFit, diagramWheelZoom, diagramZoomPan, ER_CARD_WIDTH, ER_GRID_SIZE, ER_HEADER_HEIGHT, ER_ROW_HEIGHT,
  initialDiagramPositions, insertRouteSegment, moveRouteSegment, normalizeRoute, relationshipRoute, roundedPath, routeSegmentDirection, type Point } from '../er-diagram';
import { schemaDiagram, schemaObjectKey, type SchemaSnapshot } from '../schema-tools';
import { TAB_GROUP_COLORS } from '../tab-groups';

type Drag = { kind: 'node' | 'pan'; key: string; pointer: number; start: Point; original: Point } |
  { kind: 'handle' | 'segment'; key: string; pointer: number; start: Point; points: Point[]; index: number; anchor: Point; moved: boolean };
type Settings = { kind: 'table' | 'link'; key: string; position: Point };
const DEFAULT_PAN: Point = { x: 0, y: 80 };
const CARD_INSET = 12;
const KEY_BADGE_STEP = 24;

function createTextMeasurer() {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  const family = context ? getComputedStyle(document.body).fontFamily : 'sans-serif';
  return (text: string, size: number, weight = 400) => {
    if (!context) return text.length * size;
    context.font = `${weight} ${size}px ${family}`;
    return Math.ceil(context.measureText(text).width);
  };
}
export type { DiagramPanel } from '../../../shared/diagram-window';

function SettingsIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 3h4l.6 2.5 1.6.9 2.5-.7 2 3.5-1.8 1.8v2l1.8 1.8-2 3.5-2.5-.7-1.6.9L14 21h-4l-.6-2.5-1.6-.9-2.5.7-2-3.5L5.1 13v-2L3.3 9.2l2-3.5 2.5.7 1.6-.9L10 3Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>;
}

export function DiagramSidebar({ title, hidden, onClose, children }: { title: string; hidden?: boolean; onClose(): void; children: ReactNode }) {
  const heading = useId();
  return <aside className="er-diagram-sidebar" hidden={hidden} aria-labelledby={heading}>
    <div className="er-diagram-sidebar-head">
      <h3 id={heading}>{title}</h3>
      <button type="button" className="btn ghost icon" aria-label="Hide diagram sidebar" title="Hide sidebar" onClick={onClose}>✕</button>
    </div>
    <div className="er-diagram-sidebar-body">{children}</div>
  </aside>;
}

export const ErDiagram = memo(function ErDiagram({ snapshot, selected, svg, content, initialLayout, layoutRef }: {
  snapshot: SchemaSnapshot; selected: ReadonlySet<string>;
  svg: RefObject<SVGSVGElement | null>; content: RefObject<SVGGElement | null>;
  initialLayout?: DiagramLayout;
  layoutRef?: RefObject<DiagramLayout | null>;
}) {
  const marker = useId();
  const [measureText] = useState(createTextMeasurer);
  const viewport = useRef<HTMLDivElement>(null);
  const settingsPanel = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const zoomPercentRef = useRef(initialLayout?.zoomPercent ?? 100);
  const panRef = useRef<Point>(initialLayout?.pan ?? DEFAULT_PAN);
  const [positions, setPositions] = useState<Record<string, Point>>(initialLayout?.positions ?? {});
  const [offsets, setOffsets] = useState<Record<string, Point>>(initialLayout?.offsets ?? {});
  const [routes, setRoutes] = useState<Record<string, Point[]>>(initialLayout?.routes ?? {});
  const [tableAppearance, setTableAppearance] = useState<NonNullable<DiagramLayout['tableAppearance']>>(initialLayout?.tableAppearance ?? {});
  const [linkColors, setLinkColors] = useState<NonNullable<DiagramLayout['linkColors']>>(initialLayout?.linkColors ?? {});
  const [settings, setSettings] = useState<Settings | null>(null);
  const [selectedLink, setSelectedLink] = useState<string | null>(initialLayout?.selectedLink ?? null);
  const [hoveredLink, setHoveredLink] = useState<string | null>(null);
  const [panMode, setPanMode] = useState(initialLayout?.panMode ?? false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set(initialLayout?.expanded));
  const [zoomPercent, setZoomPercent] = useState(zoomPercentRef.current);
  const [pan, setPan] = useState<Point>(panRef.current);
  useImperativeHandle(layoutRef, () => ({ positions, offsets, routes, tableAppearance, linkColors, selectedLink, panMode, expanded: [...expanded], zoomPercent, pan }),
    [positions, offsets, routes, tableAppearance, linkColors, selectedLink, panMode, expanded, zoomPercent, pan]);
  const zoom = zoomPercent / 100;
  const [panning, setPanning] = useState(false);
  const { nodes, edges } = schemaDiagram(snapshot, selected);
  const hasNodes = nodes.length > 0;
  const movePan = useCallback((point: Point) => {
    setSettings(null);
    panRef.current = point;
    setPan(point);
  }, []);
  const changeZoom = useCallback((next: number, screen?: Point) => {
    const value = Math.max(Math.min(0.01, zoomPercentRef.current), Math.min(200, next));
    if (value === zoomPercentRef.current) return;
    const element = viewport.current;
    if (element) {
      const anchor = screen ?? { x: element.clientWidth / 2, y: element.clientHeight / 2 };
      movePan(diagramZoomPan(panRef.current, zoomPercentRef.current / 100, value / 100, anchor));
    }
    zoomPercentRef.current = value;
    setZoomPercent(value);
  }, [movePan]);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (event.metaKey && event.deltaY === 0) return;
      if (!event.metaKey && event.deltaX === 0 && event.deltaY === 0) return;
      event.preventDefault();
      if (event.metaKey) {
        const bounds = element.getBoundingClientRect();
        changeZoom(diagramWheelZoom(zoomPercentRef.current, event.deltaY), {
          x: event.clientX - bounds.left - element.clientLeft,
          y: event.clientY - bounds.top - element.clientTop,
        });
      } else {
        const scaleX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1;
        const scaleY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
        movePan({ x: panRef.current.x - event.deltaX * scaleX, y: panRef.current.y - event.deltaY * scaleY });
      }
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [changeZoom, hasNodes, movePan]);
  useEffect(() => {
    if (!settings) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !settingsPanel.current?.contains(event.target)) setSettings(null);
    };
    const close = () => setSettings(null);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('resize', close); };
  }, [settings]);
  const structures = new Map(snapshot.objects.map((object) => [schemaObjectKey(object.object), object]));
  const cards = nodes.map((node) => {
    const collapsed = diagramColumns(node, edges, false);
    const full = diagramColumns(node, edges, true);
    const visible = expanded.has(node.key) ? full : collapsed;
    const canToggle = collapsed.hidden > 0;
    const structure = structures.get(node.key);
    const columnInfo = new Map(structure?.columns.map((column) => [column.name, column]));
    const foreignColumns = new Set(structure?.constraints.filter((constraint) => /FOREIGN KEY/i.test(constraint.type))
      .flatMap((constraint) => constraint.columns));
    const displayName = tableAppearance[node.key]?.name?.trim() || node.path.name;
    const location = ([node.path.catalog, node.path.database, node.path.schema].filter(Boolean).join(' · ') || 'Table') +
      (node.external ? ' · external' : '');
    let width = Math.max(ER_CARD_WIDTH, measureText(displayName, 13, 650) + CARD_INSET + 42,
      measureText(location, 10) + CARD_INSET + 42);
    const rows = new Map(full.columns.map((column) => {
      const info = columnInfo.get(column);
      const keys = [info?.isPrimaryKey ? 'PK' : '', foreignColumns.has(column) ? 'FK' : ''].filter(Boolean);
      const inferred = full.inferred.has(column);
      const type = inferred ? 'ref' : (info?.type ?? '');
      const typeWidth = measureText(type, 10);
      width = Math.max(width, CARD_INSET * 2 + measureText(column, 11) + CARD_INSET + keys.length * KEY_BADGE_STEP + typeWidth);
      return [column, { keys, inferred, type, typeWidth }] as const;
    }));
    return { node, columns: visible.columns, rows, width, displayName, location, canToggle, hiddenWhenCollapsed: collapsed.hidden,
      height: diagramCardHeight(visible.columns.length, canToggle) };
  });
  const defaults = initialDiagramPositions(cards.map((card) => card.height), cards.map((card) => card.width));
  const expandableKeys = cards.filter((card) => card.canToggle).map((card) => card.node.key);
  const allExpanded = expandableKeys.length > 0 && expandableKeys.every((key) => expanded.has(key));
  const toggleTablesLabel = allExpanded ? 'Collapse all tables' : 'Expand all tables';
  const placed = cards.map((card, index) => ({ ...card, position: positions[card.node.key] ?? defaults[index] }));
  const byKey = new Map(placed.map((card) => [card.node.key, card]));
  const links = edges.flatMap((edge) => {
    const source = byKey.get(edge.source);
    const target = byKey.get(edge.target);
    if (!source || !target) return [];
    const count = Math.max(edge.sourceColumns.length, edge.targetColumns.length, 1);
    return Array.from({ length: count }, (_, index) => {
      const sourceColumn = edge.sourceColumns[index];
      const targetColumn = edge.targetColumns[index];
      const sameColumn = source.node.key === target.node.key || source.position.x === target.position.x;
      const sourceSide = sameColumn || source.position.x < target.position.x ? 'right' : 'left';
      const targetSide = sameColumn || source.position.x > target.position.x ? 'right' : 'left';
      const start = columnAnchor(source.position, source.columns, sourceColumn, sourceSide, source.width);
      const end = columnAnchor(target.position, target.columns, targetColumn, targetSide, target.width);
      const key = JSON.stringify([edge.key, index]);
      const base = relationshipRoute(start, end, sourceSide, targetSide, offsets[key]);
      const points = routes[key] ? anchorRoute(routes[key], start, end, base.points) : normalizeRoute(base.points);
      return { key, edge, start, end, sourceColumn, targetColumn, points, path: roundedPath(points) };
    });
  }).map((link, index) => ({ ...link, colorMarker: `${marker}-color-${index}` }));
  const activeLink = links.find((link) => link.key === selectedLink);
  const activeLinkAnchor = activeLink?.points[Math.floor((activeLink.points.length - 1) / 2)];
  const settingsTable = settings?.kind === 'table' ? byKey.get(settings.key) : undefined;
  const settingsLink = settings?.kind === 'link' ? links.find((link) => link.key === settings.key) : undefined;
  const renderedLinks = [
    ...links.filter((link) => link.key !== selectedLink && link.key !== hoveredLink),
    ...links.filter((link) => link.key === hoveredLink && link.key !== selectedLink),
    ...links.filter((link) => link.key === selectedLink),
  ];
  function isLinkTarget(target: EventTarget | null, key: string) {
    if (!(target instanceof Element)) return false;
    return target.closest('[data-diagram-link-key]')?.getAttribute('data-diagram-link-key') === key ||
      target.closest('[data-diagram-link-settings]')?.getAttribute('data-diagram-link-settings') === key;
  }
  function startDrag(event: PointerEvent<SVGElement>, kind: 'node' | 'pan', key: string, original: Point) {
    if (event.button !== 0 || !svg.current) return;
    event.preventDefault();
    event.stopPropagation();
    setSettings(null);
    drag.current = { kind, key, pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, original };
    svg.current.setPointerCapture(event.pointerId);
  }

  function startRouteDrag(event: PointerEvent<SVGElement>, kind: 'handle' | 'segment', key: string, points: Point[], index: number) {
    if (event.button !== 0 || !svg.current) return;
    event.preventDefault();
    event.stopPropagation();
    setSettings(null);
    const bounds = svg.current.getBoundingClientRect();
    drag.current = { kind, key, pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, points, index, moved: false,
      anchor: { x: (event.clientX - bounds.left - panRef.current.x) / zoom, y: (event.clientY - bounds.top - panRef.current.y) / zoom } };
    svg.current.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<SVGSVGElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const dx = event.clientX - current.start.x, dy = event.clientY - current.start.y;
    if (current.kind === 'pan') {
      movePan({ x: current.original.x + dx, y: current.original.y + dy });
      return;
    }
    if (current.kind === 'node') {
      const point = { x: current.original.x + dx / zoom, y: current.original.y + dy / zoom };
      setPositions((previous) => ({ ...previous, [current.key]: point }));
    } else if (current.kind === 'handle' || current.kind === 'segment') {
      const horizontal = routeSegmentDirection(current.points, current.index) === 'horizontal';
      const across = horizontal ? dx : dy;
      const along = horizontal ? dy : dx;
      // Start only when the gesture is predominantly across the grabbed segment.
      if (!current.moved && (Math.abs(across) < 3 || Math.abs(across) <= Math.abs(along))) return;
      const delta = horizontal ? { x: across / zoom, y: 0 } : { x: 0, y: across / zoom };
      const updated = current.kind === 'handle' ? moveRouteSegment(current.points, current.index, delta, current.anchor) :
        insertRouteSegment(current.points, current.index, current.anchor, { x: current.anchor.x + delta.x, y: current.anchor.y + delta.y });
      if (!current.moved && updated === current.points) return;
      current.moved = true;
      setRoutes((previous) => ({ ...previous, [current.key]: updated }));
    }
  }

  function stopDrag(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function fitDiagram() {
    if (!content.current || !viewport.current || !nodes.length) return;
    const bounds = content.current.getBBox();
    const { width, height } = viewport.current.getBoundingClientRect();
    if (width <= 0 || height <= 0) return;
    const fitted = diagramFit(bounds, { width, height });
    zoomPercentRef.current = fitted.zoomPercent;
    setZoomPercent(fitted.zoomPercent);
    movePan(fitted.pan);
  }
  function resetRoute(key: string) {
    setRoutes((current) => { const next = { ...current }; delete next[key]; return next; });
    setOffsets((current) => { const next = { ...current }; delete next[key]; return next; });
  }
  function toggleAllTables() {
    setExpanded((current) => {
      const next = new Set(current);
      for (const key of expandableKeys) {
        if (allExpanded) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  }
  function openSettings(event: MouseEvent<HTMLButtonElement>, kind: Settings['kind'], key: string) {
    event.stopPropagation();
    const bounds = viewport.current?.getBoundingClientRect();
    if (!bounds) return;
    const button = event.currentTarget.getBoundingClientRect();
    setSettings((current) => current?.kind === kind && current.key === key ? null : {
      kind, key, position: {
        x: Math.max(8, Math.min(button.right - bounds.left + 8, bounds.width - 264)),
        y: Math.max(8, Math.min(button.top - bounds.top, bounds.height - 260)),
      },
    });
  }
  function updateTable(key: string, changes: { name?: string; color?: string }) {
    setTableAppearance((current) => ({ ...current, [key]: { ...current[key], ...changes } }));
  }
  const settingsColor = settings?.kind === 'table' ? tableAppearance[settings.key]?.color :
    settings?.kind === 'link' ? linkColors[settings.key] : undefined;
  function changeSettingsColor(color: string | undefined) {
    if (!settings) return;
    if (settings.kind === 'table') updateTable(settings.key, { color });
    else setLinkColors((current) => {
      const next = { ...current };
      if (color) next[settings.key] = color; else delete next[settings.key];
      return next;
    });
  }

  return <div className="er-diagram-surface">
    <div ref={viewport} className={`er-diagram-viewport${panning ? ' panning' : ''}${panMode ? ' pan-mode' : ''}`}
      style={{ backgroundSize: `${ER_GRID_SIZE * zoom}px ${ER_GRID_SIZE * zoom}px`, backgroundPosition: `${pan.x}px ${pan.y}px` }}>
      <svg ref={svg} role="group" aria-label="Table relationship diagram" width="100%" height="100%"
        onPointerDownCapture={(event) => {
          if (!panMode) return;
          startDrag(event, 'pan', '', panRef.current);
          if (drag.current?.kind === 'pan') setPanning(true);
        }}
        onPointerDown={(event) => {
          if (event.target !== event.currentTarget || !viewport.current) return;
          setSelectedLink(null);
          startDrag(event, 'pan', '', panRef.current);
          if (drag.current?.kind === 'pan') setPanning(true);
        }}
        onPointerMove={moveDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={() => { drag.current = null; setPanning(false); }}>
        <defs>{(['normal', 'active'] as const).map((state) => <marker key={state} id={`${marker}-${state}`}
          viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M 0 0 L 10 5 L 0 10 z" fill={state === 'active' ? 'var(--primary)' : 'var(--text-3)'} />
        </marker>)}
          {links.filter((link) => linkColors[link.key]).map((link) => <marker key={link.key} id={link.colorMarker}
            viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill={linkColors[link.key]} />
          </marker>)}
        </defs>
        <g ref={content} data-diagram-content="" transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
        {renderedLinks.map((link) => {
          const active = selectedLink === link.key || hoveredLink === link.key;
          return <g key={link.key} className={`er-diagram-link${selectedLink === link.key ? ' selected' : ''}${hoveredLink === link.key ? ' hovered' : ''}`}
          data-diagram-link-key={link.key}
          style={{ '--er-link-color': linkColors[link.key] } as CSSProperties}
          onPointerEnter={() => setHoveredLink(link.key)} onPointerLeave={(event) => {
            if (!isLinkTarget(event.relatedTarget, link.key)) setHoveredLink((current) => current === link.key ? null : current);
          }}>
          <title>{link.edge.label}</title>
          <path className="er-diagram-link-line" d={link.path}
            markerEnd={`url(#${active ? `${marker}-active` : linkColors[link.key] ? link.colorMarker : `${marker}-normal`})`} />
          {link.points.slice(1).map((point, index) => <path key={index} className={`er-diagram-link-hit${selectedLink === link.key ? ' selected' : ''}`} vectorEffect="non-scaling-stroke"
            d={`M ${link.points[index].x} ${link.points[index].y} L ${point.x} ${point.y}`} onPointerDown={(event) => {
              if (event.button !== 0) return;
              if (selectedLink !== link.key) { event.preventDefault(); event.stopPropagation(); setSelectedLink(link.key); }
              else startRouteDrag(event, 'segment', link.key, link.points, index);
            }} />)}
          <circle className="er-diagram-link-start" cx={link.start.x} cy={link.start.y} r="3" />
        </g>;
        })}
        {placed.map((card) => {
          const { node, position, columns, width, displayName, location, height: cardHeight } = card;
          const appearance = tableAppearance[node.key];
          return <g key={node.key} className="er-diagram-table" transform={`translate(${position.x}, ${position.y})`}>
            <rect className="er-diagram-card" width={width} height={cardHeight} rx="8" style={appearance?.color ? { stroke: appearance.color } : undefined} />
            <g className="er-diagram-card-header" onPointerDown={(event) => startDrag(event, 'node', node.key, position)}>
              <path className="er-diagram-header-bg" style={appearance?.color ? { fill: `color-mix(in srgb, ${appearance.color} 24%, var(--bg))` } : undefined}
                d={`M 8 0 H ${width - 8} Q ${width} 0 ${width} 8 V ${ER_HEADER_HEIGHT} H 0 V 8 Q 0 0 8 0 Z`} />
              <text className="er-diagram-table-name" x={CARD_INSET} y="18"><title>{describePath(node.path)}</title>{displayName}</text>
              <text className="er-diagram-table-location" x={CARD_INSET} y="33">{location}</text>
              {!panMode && <foreignObject className={`er-diagram-ui er-diagram-table-settings${settings?.kind === 'table' && settings.key === node.key ? ' open' : ''}`}
                x={width - 32} y="8" width="26" height="26">
                <button type="button" className="btn ghost icon er-diagram-settings-button" aria-label={`Settings for table ${node.path.name}`}
                  title="Table settings" aria-expanded={settings?.kind === 'table' && settings.key === node.key}
                  onPointerDown={(event) => event.stopPropagation()} onClick={(event) => openSettings(event, 'table', node.key)}><SettingsIcon /></button>
              </foreignObject>}
            </g>
            {columns.length === 0 && <text className="er-diagram-column-muted" x="12" y={ER_HEADER_HEIGHT + 18}>No columns available</text>}
            {columns.map((column, index) => {
              const { keys, inferred, type, typeWidth } = card.rows.get(column)!;
              const typeX = width - CARD_INSET;
              const badgeX = typeX - typeWidth - keys.length * KEY_BADGE_STEP;
              return <g key={column} transform={`translate(0, ${ER_HEADER_HEIGHT + index * ER_ROW_HEIGHT})`}>
                <line className="er-diagram-row-line" x1="0" x2={width} y1="0" y2="0" />
                {keys.map((key, keyIndex) => <g key={key} className="er-diagram-key-badge" transform={`translate(${badgeX + keyIndex * KEY_BADGE_STEP}, 7)`}>
                  <title>{key === 'PK' ? 'Primary key' : 'Foreign key'}</title>
                  <rect width="20" height="14" rx="4" />
                  <text x="10" y="10" textAnchor="middle">{key}</text>
                </g>)}
                <text className="er-diagram-column-name" x={CARD_INSET} y="18"><title>{column}</title>{column}</text>
                <text className="er-diagram-column-type" x={typeX} y="18" textAnchor="end">
                  <title>{inferred ? 'From relationship metadata' : type}</title>{type}
                </text>
              </g>;
            })}
            {card.canToggle && <foreignObject x="0" y={ER_HEADER_HEIGHT + Math.max(columns.length, 1) * ER_ROW_HEIGHT} width={width} height={ER_ROW_HEIGHT}>
              <button type="button" className="er-diagram-more" onClick={() => setExpanded((current) => {
                const next = new Set(current);
                if (next.has(node.key)) next.delete(node.key); else next.add(node.key);
                return next;
              })}>{expanded.has(node.key) ? 'Show less' : `… ${card.hiddenWhenCollapsed} more`}</button>
            </foreignObject>}
          </g>;
        })}
        </g>
        {activeLink && activeLinkAnchor && !panMode && <g className="er-diagram-selection-overlay" transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {activeLink.points.slice(1).map((point, index) => <circle key={index} className="er-diagram-link-handle"
            cx={(activeLink.points[index].x + point.x) / 2} cy={(activeLink.points[index].y + point.y) / 2}
            r={5 / zoom} vectorEffect="non-scaling-stroke"
            style={{ cursor: routeSegmentDirection(activeLink.points, index) === 'horizontal' ? 'ew-resize' : 'ns-resize' }}
            aria-label={`Move relationship segment ${index + 1}`} onPointerDown={(event) => startRouteDrag(event, 'handle', activeLink.key, activeLink.points, index)} />)}
          <foreignObject
            data-diagram-link-settings={activeLink.key} x={activeLinkAnchor.x + 8 / zoom}
            y={activeLinkAnchor.y - 36 / zoom} width={60 / zoom} height={30 / zoom}
            onPointerEnter={() => setHoveredLink(activeLink.key)} onPointerLeave={(event) => {
              if (!isLinkTarget(event.relatedTarget, activeLink.key)) setHoveredLink((current) => current === activeLink.key ? null : current);
            }}>
            <div className="er-diagram-link-actions" style={{ gap: 4 / zoom }}>
              <button type="button" className="btn ghost icon er-diagram-settings-button"
                style={{ width: 26 / zoom, height: 26 / zoom }} aria-label={`Settings for relationship ${activeLink.edge.label}${activeLink.edge.sourceColumns.length > 1 ? ` (${activeLink.sourceColumn} → ${activeLink.targetColumn})` : ''}`}
                title="Relationship settings" aria-expanded={settings?.kind === 'link' && settings.key === activeLink.key}
                onPointerDown={(event) => event.stopPropagation()} onClick={(event) => openSettings(event, 'link', activeLink.key)}>
                <SettingsIcon size={16 / zoom} />
              </button>
              <button type="button" className="btn icon er-diagram-reset-points" aria-label="Reset relationship points" title="Reset relationship points"
                style={{ width: 26 / zoom, height: 26 / zoom }}
                onPointerDown={(event) => event.stopPropagation()} onClick={() => resetRoute(activeLink.key)}>
                <svg width={16 / zoom} height={16 / zoom} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M20 10a8 8 0 1 0 0 4m0-9v5h-5" />
                </svg>
              </button>
            </div>
          </foreignObject>;
        </g>}
      </svg>
    </div>
    {settings && (settingsTable || settingsLink) && <div ref={settingsPanel} className="er-diagram-settings-popover"
      role="dialog" aria-label={settingsTable ? 'Table appearance' : 'Relationship appearance'}
      style={{ left: settings.position.x, top: settings.position.y }}>
      <div className="er-diagram-settings-head">
        <strong>{settingsTable ? 'Table appearance' : 'Relationship appearance'}</strong>
        <button type="button" className="btn ghost icon" aria-label="Close appearance settings" title="Close"
          onClick={() => setSettings(null)}>✕</button>
      </div>
      {settingsTable && <label className="er-diagram-settings-name">Display name
        <input className="input" aria-label="Table display name" autoFocus
          value={tableAppearance[settings.key]?.name ?? settingsTable.node.path.name}
          onChange={(event) => updateTable(settings.key, { name: event.target.value })} />
        <span className="muted">Only changes the name shown in this diagram.</span>
      </label>}
      <div className="er-diagram-settings-color">
        <strong>{settingsTable ? 'Table color' : 'Relationship color'}</strong>
        <div className="er-diagram-color-swatches" role="radiogroup" aria-label={settingsTable ? 'Table colors' : 'Relationship colors'}>
          {TAB_GROUP_COLORS.map((color) => <button key={color} type="button" role="radio" className="tab-group-swatch"
            aria-label={`Set color to ${color}`} aria-checked={settingsColor === color} style={{ background: color }}
            onClick={() => changeSettingsColor(color)} />)}
        </div>
        <div className="row">
          <label className="er-diagram-custom-color">Custom
            <input type="color" aria-label={settingsTable ? 'Custom table color' : 'Custom relationship color'}
              value={settingsColor ?? '#34745c'} onChange={(event) => changeSettingsColor(event.target.value)} />
          </label>
          <button type="button" className="btn small" onClick={() => changeSettingsColor(undefined)}>Reset color</button>
        </div>
        {settingsLink && <span className="muted">The color is shown when the relationship is not highlighted.</span>}
      </div>
    </div>}
    {!nodes.length && <div className="er-diagram-empty">{snapshot.objects.some((object) => object.kind === 'table') ? 'Select tables to show their relationships.' : 'No tables found in the scanned locations.'}</div>}
    <div className="row er-diagram-toolbar" aria-label="Diagram controls">
      <button type="button" className="btn small footer-tooltip" data-tooltip="Zoom out" aria-label="Zoom out" disabled={zoomPercent <= 0.01} onClick={() => changeZoom(zoomPercentRef.current - 25)}>−</button>
      <button type="button" className="btn small footer-tooltip" data-tooltip="Reset zoom to 100%" aria-label="Reset zoom" onClick={() => changeZoom(100)}>{zoomPercent < 1 ? zoomPercent.toPrecision(2) : Math.round(zoomPercent)}%</button>
      <button type="button" className="btn small footer-tooltip" data-tooltip="Zoom in" aria-label="Zoom in" disabled={zoomPercent >= 200} onClick={() => changeZoom(zoomPercentRef.current + 25)}>+</button>
      <span className="er-diagram-toolbar-divider" aria-hidden="true" />
      <button type="button" className="btn small icon footer-tooltip" data-tooltip="Fit diagram in view" aria-label="Fit diagram in view" disabled={!nodes.length} onClick={fitDiagram}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5M8 12h8m-4-4v8" /></svg>
      </button>
      <button type="button" className="btn small icon footer-tooltip" data-tooltip="Reset viewport position" aria-label="Reset viewport position"
        disabled={!hasNodes || (pan.x === DEFAULT_PAN.x && pan.y === DEFAULT_PAN.y)} onClick={() => movePan(DEFAULT_PAN)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m3 10 9-7 9 7M5 9v11h14V9M10 20v-6h4v6" />
        </svg>
      </button>
      <button type="button" className="btn small icon footer-tooltip" data-tooltip={panMode ? 'Exit pan mode' : 'Pan mode: drag anywhere to move the canvas'}
        aria-label="Pan mode" aria-pressed={panMode} onClick={() => setPanMode((current) => !current)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 12V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v6c0 4-2 7-6 7h-3c-2 0-3.5-1-4.5-2.5L4 14a1.7 1.7 0 0 1 2.7-2z" /></svg>
      </button>
      <span className="er-diagram-toolbar-divider" aria-hidden="true" />
      <button type="button" className="btn small icon footer-tooltip" data-tooltip="Reset table positions" aria-label="Reset table positions"
        disabled={!cards.some((card) => positions[card.node.key])} onClick={() => setPositions((current) => {
          const next = { ...current };
          for (const card of cards) delete next[card.node.key];
          return next;
        })}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 4v5h5M3.7 9a8.5 8.5 0 1 1 .5 7" />
        </svg>
      </button>
      <button type="button" className="btn small icon footer-tooltip" data-tooltip={toggleTablesLabel} aria-label={toggleTablesLabel}
        disabled={!expandableKeys.length} onClick={toggleAllTables}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={allExpanded ? 'M8 5l4 4 4-4M8 19l4-4 4 4' : 'M8 9l4-4 4 4M8 15l4 4 4-4'} />
        </svg>
      </button>
    </div>
  </div>;
});
