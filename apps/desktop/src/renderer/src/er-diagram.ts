import type { schemaDiagram } from './schema-tools';

type Diagram = ReturnType<typeof schemaDiagram>;
export type DiagramNode = Diagram['nodes'][number];
export type DiagramEdge = Diagram['edges'][number];
export type Point = { x: number; y: number };

export const ER_CARD_WIDTH = 250;
export const ER_HEADER_HEIGHT = 42;
export const ER_ROW_HEIGHT = 27;
export const ER_GRID_SIZE = 20;
const ER_PADDING = 42;

export function diagramWheelZoom(percent: number, deltaY: number): number {
  return Math.max(Math.min(0.01, percent), Math.min(200, percent - 5 * Math.sign(deltaY)));
}

export function diagramZoomPan(pan: Point, fromZoom: number, toZoom: number, anchor: Point): Point {
  const ratio = toZoom / fromZoom;
  return { x: anchor.x - (anchor.x - pan.x) * ratio, y: anchor.y - (anchor.y - pan.y) * ratio };
}

export function diagramColumns(node: DiagramNode, edges: DiagramEdge[], expanded: boolean) {
  const referenced = new Set(edges.flatMap((edge) => [
    ...(edge.source === node.key ? edge.sourceColumns : []),
    ...(edge.target === node.key ? edge.targetColumns : []),
  ]));
  const all = [...node.columns, ...[...referenced].filter((column) => !node.columns.includes(column))];
  const columns = expanded ? all : all.filter((column, index) => index < 6 || referenced.has(column));
  return { columns, hidden: all.length - columns.length, inferred: new Set(all.filter((column) => !node.columns.includes(column))) };
}

export function diagramCardHeight(rowCount: number, hasMore: boolean): number {
  return ER_HEADER_HEIGHT + Math.max(rowCount, 1) * ER_ROW_HEIGHT + (hasMore ? ER_ROW_HEIGHT : 0);
}

export function initialDiagramPositions(heights: number[], widths: number[] = []): Point[] {
  const result: Point[] = [];
  let y = ER_PADDING;
  for (let index = 0; index < heights.length; index += 3) {
    const row = heights.slice(index, index + 3);
    let x = ER_PADDING;
    row.forEach((_, column) => {
      result.push({ x, y });
      x += (widths[index + column] ?? ER_CARD_WIDTH) + 100;
    });
    y += Math.max(...row) + 100;
  }
  return result;
}

export function columnAnchor(position: Point, columns: string[], column: string | undefined, side: 'left' | 'right', width = ER_CARD_WIDTH): Point {
  const index = column === undefined ? -1 : columns.indexOf(column);
  return {
    x: position.x + (side === 'right' ? width : 0),
    y: position.y + (index < 0 ? ER_HEADER_HEIGHT / 2 : ER_HEADER_HEIGHT + (index + 0.5) * ER_ROW_HEIGHT),
  };
}

export function roundedPath(points: Point[]): string {
  const distinct = points.filter((point, index) => !index || point.x !== points[index - 1].x || point.y !== points[index - 1].y);
  let path = `M ${distinct[0].x} ${distinct[0].y}`;
  for (let index = 1; index < distinct.length - 1; index++) {
    const previous = distinct[index - 1], point = distinct[index], next = distinct[index + 1];
    const before = Math.hypot(point.x - previous.x, point.y - previous.y);
    const after = Math.hypot(next.x - point.x, next.y - point.y);
    const incoming = { x: (point.x - previous.x) / before, y: (point.y - previous.y) / before };
    const outgoing = { x: (next.x - point.x) / after, y: (next.y - point.y) / after };
    if (incoming.x * outgoing.x + incoming.y * outgoing.y !== 0) {
      path += ` L ${point.x} ${point.y}`;
      continue;
    }
    const radius = Math.min(8, before / 2, after / 2);
    path += ` L ${point.x - incoming.x * radius} ${point.y - incoming.y * radius} Q ${point.x} ${point.y} ${point.x + outgoing.x * radius} ${point.y + outgoing.y * radius}`;
  }
  const last = distinct[distinct.length - 1];
  return `${path} L ${last.x} ${last.y}`;
}

export function normalizeRoute(points: Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const last = result.at(-1);
    if (last && last.x === point.x && last.y === point.y) continue;
    while (result.length >= 2) {
      const a = result[result.length - 2], b = result[result.length - 1];
      if ((a.x === b.x && b.x === point.x) || (a.y === b.y && b.y === point.y)) result.pop();
      else break;
    }
    result.push(point);
  }
  return result;
}

const snap = (value: number) => Math.round(value / ER_GRID_SIZE) * ER_GRID_SIZE;

function alignToGrid(value: number, candidates: number[]): number {
  const grid = snap(value);
  const matching = candidates.filter((candidate) => snap(candidate) === grid);
  return matching.length ? matching.reduce((best, candidate) =>
    Math.abs(candidate - value) < Math.abs(best - value) ? candidate : best) : grid;
}

export function moveRoutePoint(points: Point[], index: number, target: Point): Point[] {
  if (index <= 0 || index >= points.length - 1) return points;
  const next = points.map((point) => ({ ...point }));
  const previous = next[index - 1], current = next[index], following = next[index + 1];
  const previousHorizontal = previous.y === current.y;
  const followingHorizontal = following.y === current.y;
  if (previousHorizontal === followingHorizontal) return points;
  let x = alignToGrid(target.x, [previous.x, following.x]), y = alignToGrid(target.y, [previous.y, following.y]);
  if (index === 1) {
    if (previousHorizontal) y = previous.y; else x = previous.x;
  }
  if (index === points.length - 2) {
    if (followingHorizontal) y = following.y; else x = following.x;
  }
  current.x = x; current.y = y;
  if (index > 1) {
    if (previousHorizontal) previous.y = y; else previous.x = x;
  }
  if (index < points.length - 2) {
    if (followingHorizontal) following.y = y; else following.x = x;
  }
  return normalizeRoute(next);
}

export function routeSegmentDirection(points: Point[], index: number): 'horizontal' | 'vertical' {
  return points[index].y === points[index + 1].y ? 'vertical' : 'horizontal';
}

export function moveRouteSegment(points: Point[], index: number, delta: Point, anchor: Point): Point[] {
  const a = points[index], b = points[index + 1];
  if (!a || !b || (a.x === b.x && a.y === b.y) || (a.x !== b.x && a.y !== b.y)) return points;
  if (routeSegmentDirection(points, index) === 'horizontal' ? !delta.x : !delta.y) return points;
  if (points.length === 2) return insertRouteSegment(points, index, anchor, { x: anchor.x + delta.x, y: anchor.y + delta.y });
  if (index === 0 || index === points.length - 2) {
    const first = index === 0;
    const endpoint = first ? a : b, corner = first ? b : a;
    const neighbor = points[first ? 2 : index - 1];
    const axis = a.y === b.y ? 'y' : 'x';
    const along = axis === 'y' ? 'x' : 'y';
    const position = alignToGrid(endpoint[axis] + delta[axis], [endpoint[axis], neighbor[axis]]);
    if (position === endpoint[axis]) return points;
    const distance = corner[along] - endpoint[along];
    const lead = endpoint[along] + Math.sign(distance) * Math.min(ER_GRID_SIZE, Math.abs(distance) / 2);
    const gridLead = snap(lead);
    const leadPosition = (gridLead - endpoint[along]) * (gridLead - corner[along]) < 0 ? gridLead : lead;
    // Keep a short lead at the fixed column anchor while shifting the terminal segment.
    const fixedLead = { ...endpoint, [along]: leadPosition };
    const shiftedLead = { ...fixedLead, [axis]: position };
    const shiftedCorner = { ...corner, [axis]: position };
    return normalizeRoute(first
      ? [endpoint, fixedLead, shiftedLead, shiftedCorner, ...points.slice(2)]
      : [...points.slice(0, index), shiftedCorner, shiftedLead, fixedLead, endpoint]);
  }
  const next = points.map((point) => ({ ...point }));
  if (a.y === b.y) {
    const y = alignToGrid(a.y + delta.y, [a.y, points[index - 1].y, points[index + 2].y]);
    next[index].y = y; next[index + 1].y = y;
  } else {
    const x = alignToGrid(a.x + delta.x, [a.x, points[index - 1].x, points[index + 2].x]);
    next[index].x = x; next[index + 1].x = x;
  }
  return normalizeRoute(next);
}

export function insertRouteSegment(points: Point[], index: number, anchor: Point, target: Point): Point[] {
  const a = points[index], b = points[index + 1];
  if (!a || !b) return points;
  const horizontal = a.y === b.y;
  if (!horizontal && a.x !== b.x) return points;
  const from = horizontal ? a.x : a.y, to = horizontal ? b.x : b.y;
  const length = Math.abs(to - from);
  if (!length) return points;
  const originalAxis = horizontal ? a.y : a.x;
  const newAxis = snap(horizontal ? target.y : target.x);
  if (newAxis === snap(originalAxis)) return points;
  const direction = Math.sign(to - from);
  const low = Math.min(from, to), high = Math.max(from, to);
  const firstGrid = Math.ceil((low + 0.001) / ER_GRID_SIZE) * ER_GRID_SIZE;
  const lastGrid = Math.floor((high - 0.001) / ER_GRID_SIZE) * ER_GRID_SIZE;
  let first: number, second: number;
  if (lastGrid - firstGrid >= ER_GRID_SIZE) {
    const along = horizontal ? anchor.x : anchor.y;
    first = Math.max(firstGrid, Math.min(lastGrid - ER_GRID_SIZE, snap(along)));
    second = Math.min(lastGrid, first + ER_GRID_SIZE);
    if (direction < 0) [first, second] = [second, first];
  } else {
    first = from + (to - from) / 3;
    second = from + (to - from) * 2 / 3;
  }
  const inserted = horizontal
    ? [{ x: first, y: a.y }, { x: first, y: newAxis }, { x: second, y: newAxis }, { x: second, y: a.y }]
    : [{ x: a.x, y: first }, { x: newAxis, y: first }, { x: newAxis, y: second }, { x: a.x, y: second }];
  return normalizeRoute([...points.slice(0, index + 1), ...inserted, ...points.slice(index + 1)]);
}

export function anchorRoute(points: Point[], source: Point, target: Point, fallback: Point[]): Point[] {
  if (points.length < 2) return normalizeRoute(fallback);
  if (points.length < 4) return source.x === points[0]?.x && source.y === points[0]?.y &&
    target.x === points.at(-1)?.x && target.y === points.at(-1)?.y ? points : normalizeRoute(fallback);
  const next = points.map((point) => ({ ...point }));
  next[0] = source;
  next[next.length - 1] = target;
  if (points[0].y === points[1].y) next[1].y = source.y; else next[1].x = source.x;
  if (points.at(-1)!.y === points.at(-2)!.y) next[next.length - 2].y = target.y;
  else next[next.length - 2].x = target.x;
  return normalizeRoute(next);
}

export function diagramFit(bounds: { x: number; y: number; width: number; height: number }, viewport: { width: number; height: number }) {
  const padding = Math.min(40, viewport.width / 4, viewport.height / 4);
  const scale = Math.min(2, (viewport.width - padding * 2) / Math.max(bounds.width, 1),
    (viewport.height - padding * 2) / Math.max(bounds.height, 1));
  return { zoomPercent: scale * 100, pan: {
    x: (viewport.width - bounds.width * scale) / 2 - bounds.x * scale,
    y: (viewport.height - bounds.height * scale) / 2 - bounds.y * scale,
  } };
}

export function relationshipRoute(source: Point, target: Point, sourceSide: 'left' | 'right', targetSide: 'left' | 'right',
  offset: Point = { x: 0, y: 0 }) {
  const loop = sourceSide === targetSide;
  const midpoint = {
    x: snap((loop ? (sourceSide === 'right' ? Math.max(source.x, target.x) + 80 : Math.min(source.x, target.x) - 80)
      : (source.x + target.x) / 2) + offset.x),
    y: snap((source.y + target.y) / 2 + (loop && source.y === target.y ? -40 : 0) + offset.y),
  };
  if (!offset.x && !offset.y) {
    const facing = !loop && (sourceSide === 'right' ? target.x > source.x : target.x < source.x);
    if (facing || (loop && source.y !== target.y)) {
      if (facing && source.y === target.y) {
        const points = [source, target];
        return { midpoint, points, path: roundedPath(points) };
      }
      const x = facing && (midpoint.x <= Math.min(source.x, target.x) || midpoint.x >= Math.max(source.x, target.x))
        ? (source.x + target.x) / 2 : midpoint.x;
      const points = [source, { x, y: source.y }, { x, y: target.y }, target];
      return { midpoint, points, path: roundedPath(points) };
    }
  }
  const targetLead = snap(target.x + (targetSide === 'right' ? 40 : -40));
  const points = [source, { x: midpoint.x, y: source.y }, midpoint,
    { x: targetLead, y: midpoint.y }, { x: targetLead, y: target.y }, target];
  return { midpoint, points, path: roundedPath(points) };
}
