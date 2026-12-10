/** The catalogue's dependency diagrams and the projection of dependencies around a single kind. */
import { byCodePoint } from '../../../../src/model/order.js';
import { entityAddress } from '../address.js';

interface LinkNode {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly label?: unknown;
}

interface LinkEdge {
  readonly node?: LinkNode;
}

export interface DependenciesAnswer {
  readonly name?: unknown;
  readonly label?: unknown;
  readonly kinds?: readonly (LinkNode & { readonly area?: unknown; readonly derivesFrom?: readonly LinkNode[] })[];
  readonly derivesFrom?: { readonly edges?: readonly LinkEdge[] };
  readonly derivedBy?: { readonly edges?: readonly LinkEdge[] };
}

interface GraphNode {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly href?: string;
}

interface Graph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly (readonly [string, string])[];
}

const PAGE_NODES = 16;
const PAGE_EDGES = 36;
const LABEL_LENGTH = 64;
const LINK_LENGTH = 128;
const MERMAID_LABEL_ESCAPES = new Set(['#', '"', '<', '>', '&', '%', '`']);

/**
 * The engine's own kinds, `system.*`: the graph's bookkeeping, never a kind the product declares. They are left out of every
 * picture here, their edges with them, so the one place a reader's dependency graph is cut is this projection (ALX-3148,
 * item 3) — the answer `catalogueDependencies` still states what the graph holds.
 */
const ENGINE_KIND_PREFIX = 'system.';

const isEngineKind = (name: unknown): boolean => typeof name === 'string' && name.startsWith(ENGINE_KIND_PREFIX);

/** Mermaid recognizes numeric escapes in quoted text. Keep the label on one line and within the diagram budget. */
function quoted(label: string): string {
  const escaped = [...label].map((character) => {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return ' ';
    return MERMAID_LABEL_ESCAPES.has(character) ? `#${code};` : character;
  }).join('');
  return `"${escaped}"`;
}

/** One kind, when the answer holds the fields the graph needs and the kind is the product's own. */
function linkNode(node: LinkNode | undefined): GraphNode | undefined {
  if (typeof node?.name !== 'string' || node.name === '' || isEngineKind(node.name)) return undefined;
  return {
    id: typeof node.id === 'string' ? node.id : node.name,
    name: node.name,
    label: typeof node.label === 'string' && node.label !== '' ? node.label : node.name,
    ...(typeof node.id === 'string' ? { href: entityAddress('catalogue', node.id) } : {}),
  };
}

/** One kind's own dependencies and dependants. */
export function focusedGraph(data: DependenciesAnswer): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, readonly [string, string]>();
  const add = (node: GraphNode): void => { nodes.set(node.id, node); };
  const link = (from: GraphNode, to: GraphNode): void => {
    add(from); add(to);
    edges.set(`${from.id}\u0000${to.id}`, [from.id, to.id]);
  };
  const self = linkNode(data);
  if (self !== undefined) {
    add(self);
    for (const edge of data.derivesFrom?.edges ?? []) {
      const dependency = linkNode(edge.node);
      if (dependency !== undefined) link(dependency, self);
    }
    for (const edge of data.derivedBy?.edges ?? []) {
      const dependent = linkNode(edge.node);
      if (dependent !== undefined) link(self, dependent);
    }
  }
  return {
    nodes: [...nodes.values()].sort((left, right) => byCodePoint(left.name, right.name)),
    edges: [...edges.values()].sort((left, right) => byCodePoint(left[0], right[0]) || byCodePoint(left[1], right[1])),
  };
}

/** Keep each dependency with its dependent's area, carrying the prerequisite into that picture from any area. */
export function catalogueAreas(data: DependenciesAnswer): ReadonlyMap<string, readonly Graph[]> {
  const areas = new Map<string, NonNullable<DependenciesAnswer['kinds']>[number][]>();
  for (const kind of data.kinds ?? []) {
    // The engine's own kinds name no area of the product and draw no picture: a group left with none of them is no group.
    if (typeof kind.name !== 'string' || isEngineKind(kind.name)) continue;
    const area = typeof kind.area === 'string' ? kind.area : '';
    const kinds = areas.get(area) ?? [];
    kinds.push(kind);
    areas.set(area, kinds);
  }
  return new Map([...areas].sort(([left], [right]) => byCodePoint(left, right))
    .map(([area, kinds]) => [area, pagesOf(kinds)]));
}

/** Pack complete edges into each page, repeating a node on the next page when one connection spans the page break. */
function pagesOf(kinds: NonNullable<DependenciesAnswer['kinds']>): readonly Graph[] {
  const pages: Graph[] = [];
  let nodes = new Map<string, GraphNode>();
  let edges: [string, string][] = [];
  const flush = (): void => {
    if (nodes.size === 0) return;
    pages.push({ nodes: [...nodes.values()], edges });
    nodes = new Map();
    edges = [];
  };
  const add = (kind: GraphNode, dependency?: GraphNode): void => {
    const extra = Number(!nodes.has(kind.id)) + Number(dependency !== undefined && dependency.id !== kind.id && !nodes.has(dependency.id));
    if (nodes.size + extra > PAGE_NODES || edges.length >= PAGE_EDGES) flush();
    nodes.set(kind.id, kind);
    if (dependency !== undefined) {
      nodes.set(dependency.id, dependency);
      edges.push([dependency.id, kind.id]);
    }
  };
  for (const kind of kinds) {
    const target = linkNode(kind);
    if (target === undefined) continue;
    const prerequisites = (kind.derivesFrom ?? []).map(linkNode).filter((node) => node !== undefined);
    if (prerequisites.length === 0) add(target);
    for (const prerequisite of prerequisites) add(target, prerequisite);
  }
  flush();
  return pages;
}

/** How many columns the edges need: every node one after the deepest prerequisite that feeds it. */
function layersOf(graph: Graph): number {
  const depth = new Map<string, number>(graph.nodes.map((node) => [node.id, 0] as const));
  for (let pass = 0; pass < graph.nodes.length; pass++) {
    let changed = false;
    for (const [from, to] of graph.edges) {
      const next = Math.min(graph.nodes.length, (depth.get(from) ?? 0) + 1);
      if ((depth.get(to) ?? 0) < next) { depth.set(to, next); changed = true; }
    }
    if (!changed) break;
  }
  return Math.max(1, ...depth.values()) + 1;
}

/** The Mermaid source of the dependency graph: prerequisite on the left, the kind it feeds on the right. */
function sourceOf(graph: Graph): string {
  const ids = new Map(graph.nodes.map((node, index) => [node.id, `n${String(index)}`] as const));
  // Even if every label character needs escaping and every click line is present, a catalogue page uses < 10,000
  // characters at the page limits above. The catalogue's graph IDs are UUIDs, so their click lines always fit.
  const lines = ['flowchart LR', ...graph.nodes.map((node) => {
    const label = [...node.label];
    const visible = label.length > LABEL_LENGTH ? label.slice(0, LABEL_LENGTH - 1).join('') + '…' : node.label;
    return `  ${ids.get(node.id)!}[${quoted(visible)}]`;
  })];
  for (const [from, to] of graph.edges) lines.push(`  ${ids.get(from)!} --> ${ids.get(to)!}`);
  for (const node of graph.nodes) {
    if (node.href !== undefined && node.href.length <= LINK_LENGTH) lines.push(`  click ${ids.get(node.id)!} "${node.href}"`);
  }
  return lines.join('\n');
}

export function describeGraph(graph: Graph): { source: string; kinds: number; layers: number } {
  return { source: sourceOf(graph), kinds: graph.nodes.length, layers: layersOf(graph) };
}
