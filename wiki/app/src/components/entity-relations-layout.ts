/**
 * Where the entity-relations picture stands (madarch-47vw.18): the box each entity takes, the place the layout gives it,
 * and the curve a link is drawn as. The layout is ELK's layered algorithm, loaded when a picture is first laid out and not
 * before — the app carries it in its own chunk, so a page without a picture pays nothing for it. Everything else here is
 * arithmetic on the boxes, so the geometry can be tested without a browser.
 *
 * A row is a line of the box: its port — the point a link leaves from or arrives at — stands on the box's edge beside the
 * row, so two links between the same two boxes still meet at the rows they name and never at a guessed cardinality.
 */
import { textWidth } from '../../../../vendor/diagrammatic/src/core/text.js';
import type { ElkNode, ELK, ELKConstructorArguments } from 'elkjs/lib/elk-api.js';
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

/** The worker ELK's API drives: a layout computed in the page itself. */
type WorkerCtor = new (url?: string) => unknown;

/** The worker a loaded module carries, under the name its loader gives it: a function, `Worker`, or a `default`. */
function workerIn(held: unknown): WorkerCtor | undefined {
  if (typeof held === 'function') return held as WorkerCtor;
  if (held === null || typeof held !== 'object') return undefined;
  const record = held as Record<string, unknown>;
  if (typeof record['Worker'] === 'function') return record['Worker'] as WorkerCtor;
  const byDefault = record['default'];
  if (byDefault === null || (typeof byDefault !== 'object' && typeof byDefault !== 'function')) return undefined;
  return byDefault === held ? undefined : workerIn(byDefault);
}

/**
 * ELK's own layout, run in the page: the API asks a worker it is given, and the worker is the library's in-process
 * one — no thread, no extra request, and the algorithm loaded with the API only when a picture is first laid out. The
 * worker module answers ELK's CommonJS export under a CommonJS loader and as a module elsewhere, so both roads are
 * tried; a picture that cannot be laid out says so instead of drawing nothing.
 */
async function layoutEngine(): Promise<ELK> {
  const { default: Elk } = await import('elkjs/lib/elk-api.js');
  let Worker: WorkerCtor | undefined;
  try {
    const { createRequire } = await import('node:module');
    Worker = workerIn(createRequire(import.meta.url)('elkjs/lib/elk-worker.min.js'));
  } catch {
    // A browser holds no CommonJS loader: its worker comes from the module the bundler made of the file.
  }
  Worker ??= workerIn(await import('elkjs/lib/elk-worker.min.js'));
  if (Worker === undefined) throw new Error('the layout worker is not available');
  const workerFactory = ((url?: string) => new Worker!(url)) as unknown as NonNullable<ELKConstructorArguments['workerFactory']>;
  return new Elk({ workerFactory });
}

/** The join of a located box and its place: what the drawing reads. */
function placedOf(id: string, x: number, y: number, width: number, height: number): PlacedBox {
  return { id, x, y, width, height };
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
  return { boxes, width: Math.ceil(width), height: Math.ceil(height) };
}

/** The row's place in its box, by the row's id; the box's own title when the end is the box itself. */
function rowIndex(node: RelationNode, field: string | undefined): number {
  if (field === undefined) return -1;
  return node.fields.findIndex((one) => one.id === field);
}

/** The y of a port inside a box: the row's own line, else the box's middle. */
export function portY(box: PlacedBox, node: RelationNode, field: string | undefined): number {
  const index = rowIndex(node, field);
  if (index < 0) return box.y + box.height / 2;
  return box.y + HEADER_H + index * ROW_H + ROW_H / 2;
}

/** One link's curve, from its source's port to its target's, and the box the curve leaves from. */
export function curveOf(edge: RelationEdge, layout: RelationLayout, nodes: ReadonlyMap<string, RelationNode>): string | undefined {
  const from = layout.boxes.get(edge.from.node);
  const to = layout.boxes.get(edge.to.node);
  const source = nodes.get(edge.from.node);
  const target = nodes.get(edge.to.node);
  if (from === undefined || to === undefined || source === undefined || target === undefined) return undefined;
  const sy = portY(from, source, edge.from.field);
  const ty = portY(to, target, edge.to.field);
  if (from.id === to.id) {
    // A link out of a box and back into it loops beside the rows it joins, never across the box.
    const sx = from.x + from.width;
    const loop = 44;
    const end = ty === sy ? sy + ROW_H : ty;
    return `M${sx.toFixed(1)},${sy.toFixed(1)} C${(sx + loop).toFixed(1)},${(sy - 14).toFixed(1)} ${(sx + loop).toFixed(1)},${(end - 14).toFixed(1)} ${sx.toFixed(1)},${end.toFixed(1)}`;
  }
  const rightward = from.x + from.width / 2 <= to.x + to.width / 2;
  const sx = rightward ? from.x + from.width : from.x;
  const tx = rightward ? to.x : to.x + to.width;
  const bend = Math.max(24, Math.abs(tx - sx) / 2);
  const sign = rightward ? 1 : -1;
  return `M${sx.toFixed(1)},${sy.toFixed(1)} C${(sx + sign * bend).toFixed(1)},${sy.toFixed(1)} ${(tx - sign * bend).toFixed(1)},${ty.toFixed(1)} ${tx.toFixed(1)},${ty.toFixed(1)}`;
}

/** Where a link's words stand: the middle of its curve. */
export function labelAt(edge: RelationEdge, layout: RelationLayout, nodes: ReadonlyMap<string, RelationNode>): { x: number; y: number } | undefined {
  const from = layout.boxes.get(edge.from.node);
  const to = layout.boxes.get(edge.to.node);
  const source = nodes.get(edge.from.node);
  const target = nodes.get(edge.to.node);
  if (from === undefined || to === undefined || source === undefined || target === undefined) return undefined;
  const sx = from.x + from.width / 2;
  const tx = to.x + to.width / 2;
  return { x: (sx + tx) / 2, y: (portY(from, source, edge.from.field) + portY(to, target, edge.to.field)) / 2 };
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
