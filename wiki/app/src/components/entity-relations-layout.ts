/**
 * Where the entity-relations picture stands (madarch-47vw.18): the box each entity takes, the place the layout gives it,
 * and the curve a link is drawn as. The layout is ELK's layered algorithm, loaded when a picture is first laid out and not
 * before — the app carries it in its own chunk, so a page without a picture pays nothing for it. Everything else here is
 * arithmetic on the boxes, so the geometry can be tested without a browser.
 *
 * A row is a line of the box: its port — the point a link leaves from or arrives at — stands on the box's edge beside the
 * row, so two links between the same two boxes still meet at the rows they name and never at a guessed cardinality. The
 * picture measures everything it draws — the arcs, their words and the arrowheads — so the fit shows the whole picture and
 * a loop beside a box is never cut off; links that would share a curve and a meeting point are drawn apart.
 */
import { textWidth } from '../../../../vendor/diagrammatic/src/core/text.js';
import type { ElkNode, ELK } from 'elkjs/lib/elk-api.js';
import type { RelationEdge, RelationField, RelationModel, RelationNode } from './entity-relations-model.js';

/** The height of a box's own title row. */
export const HEADER_H = 26;
/** The height of one row inside a box. */
export const ROW_H = 18;
/** The smallest and the largest width of a box: a long name is shortened inside it, never widened past this. */
export const NODE_MIN_W = 140;
export const NODE_MAX_W = 340;
/** The gap between a row's edge and the words it holds, which is also where a link's port stands. */
const ROW_PAD = 10;
/** How far beside a box its own loop reaches, and how much further the next loop of the same row does. */
const LOOP_REACH = 44;
const LOOP_STEP = 20;
/** How far apart two links between the same two ports are drawn, and how far a link's words stand from it. */
const PARALLEL_GAP = 22;
const LABEL_GROUND_H = 14;

/** The size one box takes: its title and the widest of its rows, and one line per row. */
export function sizeOf(node: RelationNode): { readonly width: number; readonly height: number } {
  let width = textWidth(node.label, 13) + 2 * ROW_PAD;
  for (const field of node.fields) width = Math.max(width, rowWidth(field));
  return {
    width: Math.min(NODE_MAX_W, Math.max(NODE_MIN_W, Math.ceil(width))),
    height: HEADER_H + node.fields.length * ROW_H + 4,
  };
}

/** The width one row asks for: its words, its marks and the port at each edge. */
function rowWidth(field: RelationField): number {
  const marks = field.marks.join(' · ');
  return 2 * ROW_PAD + textWidth(field.label, 12) + (marks === '' ? 0 : 8 + textWidth(marks, 10));
}

/** One box as the layout places it. */
export interface PlacedBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One laid-out picture: where each box stands, and the extent of the whole. */
export interface RelationLayout {
  readonly boxes: ReadonlyMap<string, PlacedBox>;
  readonly width: number;
  readonly height: number;
  /** Where each row stands inside its box, by the row's id: read once per picture, never searched per link. */
  readonly ports?: ReadonlyMap<string, { readonly node: string; readonly index: number }>;
}

/** The layout options the picture is drawn with: layers left to right, a gap between them, one box's margin. */
const LAYOUT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.spacing.nodeNode': '24',
  'elk.layered.spacing.nodeNodeBetweenLayers': '72',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.padding': '[top=8,left=8,bottom=8,right=8]',
} as const;

/**
 * ELK's own layout, run in the page: the library's bundled build carries its worker, so a layout costs one lazy chunk
 * and no second request, and nothing of it is in the page's first load. A host that cannot load the chunk fails here,
 * and the picture says so with the cause and a press to try again.
 */
async function layoutEngine(): Promise<ELK> {
  const { default: Elk } = await import('elkjs/lib/elk.bundled.js');
  return new Elk();
}

/** The join of a located box and its place: what the drawing reads. */
function placedOf(id: string, x: number, y: number, width: number, height: number): PlacedBox {
  return { id, x, y, width, height };
}

/** Where every row stands in the box it belongs to, by the row's id. */
export function portsOf(model: Pick<RelationModel, 'nodes'>): ReadonlyMap<string, { readonly node: string; readonly index: number }> {
  const ports = new Map<string, { readonly node: string; readonly index: number }>();
  for (const node of model.nodes) {
    for (const [index, field] of node.fields.entries()) ports.set(field.id, { node: node.id, index });
  }
  return ports;
}

/**
 * The whole picture, laid out: ELK places the boxes by the links between them, and a link from a row to a row of another
 * box still pulls its two boxes apart, since a row's links are the box's links. A link from a box to itself shapes no
 * layer — the drawing loops it beside the row it starts at.
 */
export async function layoutRelations(model: RelationModel): Promise<RelationLayout> {
  const sizes = new Map(model.nodes.map((node) => [node.id, sizeOf(node)]));
  const links = model.edges
    .filter((edge) => edge.from.node !== edge.to.node)
    .map((edge, at) => ({ id: `link-${String(at)}`, sources: [edge.from.node], targets: [edge.to.node] }));
  const engine = await layoutEngine();
  const graph: ElkNode = {
    id: 'entity-relations',
    layoutOptions: { ...LAYOUT_OPTIONS },
    children: model.nodes.map((node) => {
      const size = sizes.get(node.id)!;
      return { id: node.id, width: size.width, height: size.height };
    }),
    edges: links,
  };
  const laid = await engine.layout(graph);
  const boxes = new Map<string, PlacedBox>();
  let width = 0;
  let height = 0;
  for (const child of laid.children ?? []) {
    const size = sizes.get(child.id);
    if (size === undefined) continue;
    const placed = placedOf(child.id, child.x ?? 0, child.y ?? 0, child.width ?? size.width, child.height ?? size.height);
    boxes.set(placed.id, placed);
    width = Math.max(width, placed.x + placed.width);
    height = Math.max(height, placed.y + placed.height);
  }
  return { boxes, width: Math.ceil(width), height: Math.ceil(height), ports: portsOf(model) };
}

/** The row's place in its box, by the row's id; the box's own title when the end is the box itself. */
function rowIndex(node: RelationNode, field: string | undefined, ports: RelationLayout['ports']): number {
  if (field === undefined) return -1;
  const held = ports?.get(field);
  if (held !== undefined) return held.node === node.id ? held.index : -1;
  return node.fields.findIndex((one) => one.id === field);
}

/** The y of a port inside a box: the row's own line, else the box's middle. */
export function portY(box: PlacedBox, node: RelationNode, field: string | undefined, ports?: RelationLayout['ports']): number {
  const index = rowIndex(node, field, ports);
  if (index < 0) return box.y + box.height / 2;
  return box.y + HEADER_H + index * ROW_H + ROW_H / 2;
}

/** A point of the picture's own units, and the box it stands on. */
interface Port {
  readonly box: PlacedBox;
  readonly x: number;
  readonly y: number;
}

/** One link as the picture draws it: its arc, whether it is a box's own loop, and where its words stand. */
export interface DrawnEdge {
  readonly d: string;
  readonly self: boolean;
  readonly label?: { readonly x: number; readonly y: number };
}

/** Everything the picture holds: a drawn arc per link, the place labels stand, and the bounds of the whole. */
export interface Picture {
  /** The arcs, in the order of the model's links; a link whose ends the layout holds no box for is not drawn. */
  readonly edges: readonly (DrawnEdge | undefined)[];
  /** The picture's own units from (0, 0): the drawing is moved by `offset` and fitted to `width` × `height`. */
  readonly width: number;
  readonly height: number;
  readonly offset: { readonly x: number; readonly y: number };
}

/** The area one label's ground covers, as the drawing paints it around the words' point. */
export function labelGround(label: string, at: { readonly x: number; readonly y: number }): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  return { x: at.x - textWidth(label, 11) / 2 - 4, y: at.y - 16, width: textWidth(label, 11) + 8, height: LABEL_GROUND_H };
}

/** The point of a cubic Bézier at its middle: where a link's words stand. */
function middleOf(p0: { x: number; y: number }, p1: { x: number; y: number }, p2: { x: number; y: number }, p3: { x: number; y: number }): { x: number; y: number } {
  return { x: (p0.x + 3 * p1.x + 3 * p2.x + p3.x) / 8, y: (p0.y + 3 * p1.y + 3 * p2.y + p3.y) / 8 };
}

/** How far a link of a shared pair of ports bows aside: the first straight, the second one way, the third the other. */
function bowOf(index: number): number {
  if (index === 0) return 0;
  const step = Math.ceil(index / 2);
  return (index % 2 === 1 ? -1 : 1) * step * PARALLEL_GAP;
}

/**
 * The picture the layout and the links make: one pass over the links, their ends looked up in maps built once, every arc
 * and its words the same for the same picture. A loop leaves and returns at the rows it joins — the same row included, so
 * a link from a row to itself comes back to that row and never to its neighbour — and links between the same two ports are
 * drawn apart, so an `A → B` beside a `B → A` is two visible arcs with two readable labels.
 */
export function pictureOf(model: RelationModel, layout: RelationLayout, nodes: ReadonlyMap<string, RelationNode>): Picture {
  const ports = layout.ports ?? portsOf(model);
  const pairs = new Map<string, number>();
  const edges: (DrawnEdge | undefined)[] = [];
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  const keep = (point: { readonly x: number; readonly y: number }): void => {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  };
  for (const box of layout.boxes.values()) {
    keep({ x: box.x, y: box.y });
    keep({ x: box.x + box.width, y: box.y + box.height });
  }
  for (const edge of model.edges) {
    const fromBox = layout.boxes.get(edge.from.node);
    const toBox = layout.boxes.get(edge.to.node);
    const source = nodes.get(edge.from.node);
    const target = nodes.get(edge.to.node);
    if (fromBox === undefined || toBox === undefined || source === undefined || target === undefined) {
      edges.push(undefined);
      continue;
    }
    const self = fromBox.id === toBox.id;
    const sy = portY(fromBox, source, edge.from.field, ports);
    const ty = portY(toBox, target, edge.to.field, ports);
    const key = self ? `self\u0000${fromBox.id}\u0000${String(sy)}\u0000${String(ty)}` : (() => {
      const [one, other] = [`${fromBox.id}\u0000${String(sy)}`, `${toBox.id}\u0000${String(ty)}`].sort();
      return `pair\u0000${String(one)}\u0000${String(other)}`;
    })();
    const index = pairs.get(key) ?? 0;
    pairs.set(key, index + 1);
    if (self) {
      const sx = fromBox.x + fromBox.width;
      const reach = LOOP_REACH + index * LOOP_STEP;
      const c1 = sy === ty ? { x: sx + reach, y: sy - 24 } : { x: sx + reach, y: sy };
      const c2 = sy === ty ? { x: sx + reach, y: sy + 24 } : { x: sx + reach, y: ty };
      const end = { x: sx, y: ty };
      edges.push({
        d: `M${sx.toFixed(1)},${sy.toFixed(1)} C${c1.x.toFixed(1)},${c1.y.toFixed(1)} ${c2.x.toFixed(1)},${c2.y.toFixed(1)} ${end.x.toFixed(1)},${end.y.toFixed(1)}`,
        self,
        ...(edge.label === undefined ? {} : { label: middleOf({ x: sx, y: sy }, c1, c2, end) }),
      });
      for (const point of [{ x: sx, y: sy }, c1, c2, end]) keep(point);
      continue;
    }
    const rightward = fromBox.x + fromBox.width / 2 <= toBox.x + toBox.width / 2;
    const sx = rightward ? fromBox.x + fromBox.width : fromBox.x;
    const tx = rightward ? toBox.x : toBox.x + toBox.width;
    const bend = Math.max(24, Math.abs(tx - sx) / 2);
    const sign = rightward ? 1 : -1;
    const bow = bowOf(index);
    const start = { x: sx, y: sy };
    const c1 = { x: sx + sign * bend, y: sy + bow };
    const c2 = { x: tx - sign * bend, y: ty + bow };
    const end = { x: tx, y: ty };
    edges.push({
      d: `M${start.x.toFixed(1)},${start.y.toFixed(1)} C${c1.x.toFixed(1)},${c1.y.toFixed(1)} ${c2.x.toFixed(1)},${c2.y.toFixed(1)} ${end.x.toFixed(1)},${end.y.toFixed(1)}`,
      self,
      ...(edge.label === undefined ? {} : { label: middleOf(start, c1, c2, end) }),
    });
    // A cubic stands inside the hull of its four points, so the bounds of the control points hold the whole arc.
    for (const point of [start, c1, c2, end]) keep(point);
  }
  // The words under a link and the arrowhead at its end lie outside the arc's own points.
  for (const [at, edge] of edges.entries()) {
    if (edge === undefined) continue;
    const label = model.edges[at]?.label;
    if (label !== undefined && edge.label !== undefined) {
      const ground = labelGround(label, edge.label);
      keep({ x: ground.x, y: ground.y });
      keep({ x: ground.x + ground.width, y: ground.y + ground.height });
    }
    keep({ x: 0, y: 0 });
  }
  const offset = { x: minX < 4 ? 4 - minX : 0, y: minY < 4 ? 4 - minY : 0 };
  return {
    edges,
    width: Math.ceil(Math.max(maxX - minX + offset.x + 4, layout.width, 1)),
    height: Math.ceil(Math.max(maxY - minY + offset.y + 4, layout.height, 1)),
    offset,
  };
}

/** A direction a reader walks the picture in with the arrow keys. */
export type Direction = 'left' | 'right' | 'up' | 'down';

/**
 * The box a reader reaches from one box in a direction: the nearest one that stands that way, nearer along the direction
 * than across it. Ties go to the id's code-point order, so the same picture always walks the same way.
 */
export function neighbourOf(boxes: ReadonlyMap<string, PlacedBox>, from: string, direction: Direction): string | undefined {
  const start = boxes.get(from);
  if (start === undefined) return undefined;
  const [cx, cy] = [start.x + start.width / 2, start.y + start.height / 2];
  let best: { id: string; score: number } | undefined;
  for (const [id, box] of boxes) {
    if (id === from) continue;
    const dx = box.x + box.width / 2 - cx;
    const dy = box.y + box.height / 2 - cy;
    const along = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
    if (along <= 1) continue;
    const across = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = along + across * 2;
    if (best === undefined || score < best.score || (score === best.score && id < best.id)) best = { id, score };
  }
  return best?.id;
}

