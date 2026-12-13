import { sanitizedStartupEnv } from '../obs/startup-context.js';
/**
 * The diagram of one entity, rendered on the server (decision 0036, sections 7 and 8; capability views, one-view): the
 * neighbourhood the graph read layer answered, an edge and its inverse drawn once, more than `aggregateAbove` neighbours
 * of one kind folded into one node with the count, and the picture in one of the three formats — Mermaid's text, a
 * LikeC4 workspace with its laid-out view, and archify's self-contained HTML page. The same graph revision and the same
 * request give the same bytes; the clock and the machine never enter. Nothing here reads the graph: the input is what
 * `ReadContext.diagramNeighbourhood` answered, so this module is a writer of pictures, not a read surface.
 */
import { withSpanSync } from '../obs/trace.js';
import { byCodePoint } from '../model/order.js';
import { entityAddress as pageOf } from '../page-contract/diagram-links.js';
import type { DiagramNeighbourhood } from '../graph/graphql-read.js';
import { scratchBase, type DraftEnv } from '../product/home.js';
import { ARCHIFY_ERD_RENDERER, ARCHIFY_RENDERER, archifyVendorCandidates, archifyVendorFolder, copyArchifyVendor } from './archify-vendor.js';

/** One node of a diagram: an entity, or the fold of several of one kind. */
export interface DiagramNode {
  readonly id: string;
  readonly kind: string;
  /** The name the node shows: a path's last segment, the whole label otherwise (madarch-64o5.96). */
  readonly label: string;
  /** The whole label, when the shown name is its last segment: the hover text. */
  readonly title?: string;
  /** The entity's page, absent for a fold (several entities, no one page). */
  readonly href?: string;
  /** How many entities of one kind the node stands for, when it is a fold. */
  readonly count?: number;
}

/** One edge of a diagram: an edge and its inverse are one line, `both` when both directions were read. */
export interface DiagramEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly both: boolean;
}

/** The picture's data: the asked entity, its neighbours and the relations between them. */
export interface DiagramGraph {
  readonly entity: DiagramNode;
  readonly depth: number;
  readonly nodes: readonly DiagramNode[];
  readonly edges: readonly DiagramEdge[];
  /** How many entities the folds stand for, when any were folded. */
  readonly folded: number;
  /** Whether a level read short of every relation. */
  readonly truncated: boolean;
}

/**
 * The picture's data: the root, and each group of its neighbours as the read counted it — a group within the fold bound
 * is its entities, one edge each to the root; a group above it is one node with the count and the page that lists them,
 * drawn as a single edge. The layout therefore never sees more nodes than the groups and the small groups' rows.
 */
export function diagramGraphOf(neighbourhood: DiagramNeighbourhood, depth: number, aggregateAbove: number, base = ''): DiagramGraph {
  const entity = neighbourhood.entity;
  const labelOf = (uid: string): string => neighbourhood.labels.get(uid) ?? uid;
  // Every node's page stands under the product's own base (madarch-64o5.98): a server that serves several products
  // answers `/products/<folder>/e/...`, and a link without the prefix is a different address of that server.
  const page = (kind: string, id: string): string => `${base}${pageOf(kind, id)}`;
  // A node shows its name; a label that is a path shows its last segment, and the whole path stands as the hover text.
  const named = (id: string): { label: string; title?: string } => {
    const full = labelOf(id);
    const cut = full.lastIndexOf('/');
    return cut >= 0 && cut < full.length - 1 ? { label: full.slice(cut + 1), title: full } : { label: full };
  };
  const rootNamed = named(entity.uid);
  const root: DiagramNode = { id: entity.uid, kind: entity.kind, ...rootNamed, href: page(entity.kind, entity.uid) };
  const nodes = new Map<string, DiagramNode>([[root.id, root]]);
  const edges: DiagramEdge[] = [];
  let folded = 0;
  for (const group of neighbourhood.groups) {
    // The edge's words are the published catalogue's (owner's decision, 2026-11-15). A relation the catalogue names no
    // words for draws no edge: the declaration key never reaches a diagram, and no renderer writes an empty label.
    const word = group.label ?? '';
    if (group.total > aggregateAbove) {
      const kindWord = neighbourhood.kindWords.get(group.kind) ?? group.kind;
      const id = `fold:${group.side}:${group.relation}:${group.kind}`;
      const listed = neighbourhood.kindPages.get(group.kind);
      nodes.set(id, { id, kind: group.kind, label: `${kindWord} · ${String(group.total)}`, count: group.total, ...(listed === undefined ? {} : { href: `${base}${listed}` }) });
      folded += group.total;
      if (word !== '') edges.push(group.side === 'out' ? { from: root.id, to: id, label: word, both: false } : { from: id, to: root.id, label: word, both: false });
      continue;
    }
    for (const uid of group.nodes) {
      const held = neighbourhood.nodes.get(uid);
      if (held === undefined) continue;
      nodes.set(uid, { id: uid, kind: held.kind, ...named(uid), href: page(held.kind, uid) });
      if (word !== '') edges.push(group.side === 'out' ? { from: root.id, to: uid, label: word, both: false } : { from: uid, to: root.id, label: word, both: false });
    }
  }
  edges.sort((left, right) => byCodePoint(left.from, right.from) || byCodePoint(left.to, right.to) || byCodePoint(left.label, right.label));
  return { entity: root, depth, nodes: [...nodes.values()].sort((left, right) => byCodePoint(left.id, right.id)), edges, folded, truncated: neighbourhood.truncated };
}

/** The Mermaid source of one picture: one flowchart, one line per edge, a click per node that has a page. */
export function mermaidText(graph: DiagramGraph): string {
  const ids = new Map(graph.nodes.map((node, at) => [node.id, `n${String(at)}`]));
  const lines = ['%%{init: {"flowchart": {"curve": "linear"}}}%%', 'flowchart LR'];
  for (const node of graph.nodes) {
    const label = node.label === '' ? node.id : node.label;
    // A folded node's label already names its count («Файлы · 1 290»): the renderer adds no second one.
    lines.push(`  ${ids.get(node.id)!}["${escape(label)}"]`);
  }
  for (const edge of graph.edges) {
    const arrow = edge.both ? '<-->' : '-->';
    lines.push(`  ${ids.get(edge.from)!} ${arrow}|"${escape(edge.label)}"| ${ids.get(edge.to)!}`);
  }
  for (const node of graph.nodes) {
    if (node.href === undefined) continue;
    // The node shows its name; the hover text is the whole label, a path whole (madarch-64o5.96).
    lines.push(`  click ${ids.get(node.id)!} href "${node.href}" "${escape(node.title ?? (node.label === '' ? node.id : node.label))}"`);
  }
  // The wiki paints these classes from its seven categorical slots. A fold takes the same slot as an individual
  // node of its kind, and the page's own entity uses the focus pair.
  const byKind = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.id === graph.entity.id) continue;
    const id = ids.get(node.id)!;
    const held = byKind.get(node.kind);
    if (held === undefined) byKind.set(node.kind, [id]);
    else held.push(id);
  }
  [...byKind.keys()].sort(byCodePoint).forEach((kind, at) => {
    lines.push(`  class ${byKind.get(kind)!.join(',')} madarch-kind-${String(at % 7)}`);
  });
  const rootId = ids.get(graph.entity.id);
  if (rootId !== undefined) lines.push(`  class ${rootId} madarch-focus`);
  return `${lines.join('\n')}\n`;
}

/** A Mermaid label or name: in double quotes, a quote escaped and a line break folded. */
function escape(value: string): string {
  return value.replaceAll('"', '&quot;').replaceAll('\n', ' ');
}

/** A LikeC4 identifier: a kind's name carries dots, which LikeC4 reads as nesting, so it is respelled for the grammar. */
export function likec4Name(name: string): string {
  const replaced = name.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z]/.test(replaced) ? replaced : `_${replaced}`;
}

/** A LikeC4 identifier for a node: the entity ids are uids and folds, neither a LikeC4 name, so the position names them. */
function likec4Id(index: number): string {
  return `n${String(index)}`;
}

/** LikeC4 rejects self-relations, so their targets are another occurrence of the same entity, with its same page. */
function likec4Occurrences(graph: DiagramGraph): DiagramGraph {
  const selfTargets = new Set(graph.edges.filter((edge) => edge.from === edge.to).map((edge) => edge.to));
  const occurrence = (id: string): string => `likec4-self:${id}`;
  return {
    ...graph,
    nodes: [...graph.nodes, ...graph.nodes.filter((node) => selfTargets.has(node.id)).map((node) => ({ ...node, id: occurrence(node.id) }))],
    edges: graph.edges.map((edge) => edge.from === edge.to ? { ...edge, to: occurrence(edge.to) } : edge),
  };
}

/** The LikeC4 model, as one workspace text: the kinds, the nodes, the edges and one view of everything. */
export function likec4Workspace(graph: DiagramGraph): string {
  graph = likec4Occurrences(graph);
  const ids = new Map(graph.nodes.map((node, at) => [node.id, likec4Id(at)]));
  const kinds = [...new Set(graph.nodes.map((node) => node.kind))].sort(byCodePoint);
  const lines: string[] = ['specification {'];
  for (const kind of kinds) lines.push(`  element ${likec4Name(kind)}`);
  lines.push('}', '', 'model {');
  for (const node of graph.nodes) {
    const label = node.label === '' ? node.id : node.label;
    lines.push(`  ${ids.get(node.id)!} = ${likec4Name(node.kind)} "${quote(label)}"`);
  }
  for (const edge of graph.edges) {
    const label = edge.both ? `${edge.label} ⇄` : edge.label;
    lines.push(`  ${ids.get(edge.from)!} -> ${ids.get(edge.to)!} "${quote(label)}"`);
  }
  lines.push('}', '', 'views {', '  view index {', `    title "${quote(graph.entity.label === '' ? graph.entity.id : graph.entity.label)}"`, '    include *', '    include * -> * with { multiple true }', '  }', '', '}');
  return `${lines.join('\n')}\n`;
}

function quote(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
}

/** The LikeC4 view of one picture: the workspace text and its laid-out model, as the browser's runtime renders it. */
export interface LikeC4Picture {
  readonly format: 'likec4';
  readonly workspace: string;
  /** The laid-out model (`LikeC4Model.create` takes it): elements, relations and the `index` view at its positions. */
  readonly view: unknown;
  /** Each node's page, by the LikeC4 element id the view carries: a press on it opens that entity. */
  readonly links: Readonly<Record<string, string>>;
  /** The whole label of each node whose shown name is its last segment, by element id: the hover text (madarch-64o5.96). */
  readonly titles: Readonly<Record<string, string>>;
  /** The page's own entity, by its LikeC4 element id: it stands out from its neighbours (madarch-64o5.96). */
  readonly root: string;
}

/** Lays the picture out with LikeC4 itself: one workspace in, its laid-out model out. */
export async function likec4PictureOf(graph: DiagramGraph): Promise<LikeC4Picture> {
  const workspace = likec4Workspace(graph);
  const { LikeC4 } = await import('likec4');
  const likec4 = await LikeC4.fromSource(workspace, { logger: false, printErrors: false, throwIfInvalid: true });
  try {
    const model = await likec4.layoutedModel();
    const occurrences = likec4Occurrences(graph);
    const ids = new Map(occurrences.nodes.map((node, at) => [node.id, likec4Id(at)]));
    const links: Record<string, string> = {};
    const titles: Record<string, string> = {};
    for (const node of occurrences.nodes) {
      if (node.href !== undefined) links[ids.get(node.id)!] = node.href;
      if (node.title !== undefined) titles[ids.get(node.id)!] = node.title;
    }
    return { format: 'likec4', workspace, view: model.$data, links, titles, root: ids.get(graph.entity.id) ?? '' };
  } finally {
    await likec4[Symbol.asyncDispose]?.();
  }
}

/** One node of a laid-out LikeC4 view, as its model data holds it. */
interface LayoutNode {
  readonly id: string;
  readonly title?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
}

/** One edge of a laid-out LikeC4 view. */
interface LayoutEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly label?: string;
  readonly labelBBox?: { readonly x: number; readonly y: number };
}

/** The laid-out `index` view of a LikeC4 model, or undefined when the model holds none. */
function layoutOf(likec4: LikeC4Picture): { nodes: readonly LayoutNode[]; edges: readonly LayoutEdge[] } | undefined {
  const views = (likec4.view as { views?: Record<string, { nodes?: readonly LayoutNode[]; edges?: readonly LayoutEdge[] }> } | null)?.views;
  const view = views?.['index'];
  return view?.nodes === undefined ? undefined : { nodes: view.nodes, edges: view.edges ?? [] };
}

/** The archify component type a LikeC4 node reads as: the graph knows no archify kinds, and the picture's one look says so. */
function archifyType(index: number): string {
  return index === 0 ? 'cloud' : 'backend';
}

/** The units a text occupies at the archify renderer's own 0.6 px-per-unit advance. */
function archifyTextUnits(text: string): number {
  let units = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const wide = (code >= 0x1100 && code <= 0x115f) || code === 0x2329 || code === 0x232a
      || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe19)
      || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff);
    units += wide ? 2 : 1;
  }
  return units;
}

/** The width a sublabel needs at the renderer's preferred 9 px, so the visible text keeps a margin inside its card. */
function sublabelPreferredWidth(text: string): number {
  return archifyTextUnits(text) * 9 * 0.6;
}

/**
 * The sublabel a node can show: the whole path when it fits at the preferred 9 px inside the card, else a
 * middle-shortened path that does. The whole path stays in the node's hover title (the forwarder writes it there), so a
 * deep path never makes the archify renderer refuse the diagram and never starts at the card's edge.
 */
export function archifySublabel(text: string, width: number): string {
  const available = Math.max(1, width - 16);
  if (sublabelPreferredWidth(text) <= available) return text;
  const parts = text.split('/');
  for (let keep = parts.length - 1; keep >= 1; keep -= 1) {
    const candidate = `…/${parts.slice(-keep).join('/')}`;
    if (sublabelPreferredWidth(candidate) <= available) return candidate;
  }
  let tail = parts[parts.length - 1] ?? text;
  while (tail.length > 1 && sublabelPreferredWidth(`…${tail}`) > available) tail = tail.slice(1);
  return `…${tail}`;
}

/** Put a small one-hop neighbourhood in columns, leaving the routes and edge labels to Archify. */
function archifyNeighbourhoodLayout(graph: DiagramGraph): ReturnType<typeof layoutOf> {
  const root = graph.entity.id;
  if (graph.nodes.length > 12 || graph.edges.some(edge => edge.from !== root && edge.to !== root)) return undefined;
  const incoming = new Set(graph.edges.filter(edge => edge.to === root).map(edge => edge.from));
  const ids = new Map(graph.nodes.map((node, index) => [node.id, likec4Id(index)]));
  const left = graph.nodes.filter(node => node.id !== root && incoming.has(node.id));
  const right = graph.nodes.filter(node => node.id !== root && !incoming.has(node.id));
  const width = Math.max(180, ...graph.nodes.map(node => Math.ceil(archifyTextUnits(node.label || node.id) * 7 + 32)));
  const gap = Math.max(140, ...graph.edges.map(edge => Math.ceil(archifyTextUnits(edge.label) * 5.5 + 48)));
  const edgeNeighbour = (edge: DiagramEdge): string => edge.from === root ? edge.to : edge.from;
  const connectionsPerNeighbour = new Map<string, number>();
  for (const edge of graph.edges) {
    const neighbour = edgeNeighbour(edge);
    connectionsPerNeighbour.set(neighbour, (connectionsPerNeighbour.get(neighbour) ?? 0) + 1);
  }
  const stride = Math.max(104, 60 + Math.max(0, ...connectionsPerNeighbour.values()) * 18);
  const rows = Math.max(1, left.length, right.length);
  const centerX = left.length === 0 ? 0 : width + gap;
  const rootHeight = Math.max(60, Math.max(left.length, right.length) * 14);
  const column = (nodes: readonly DiagramNode[], x: number): LayoutNode[] => nodes.map((node, index) => ({
    id: ids.get(node.id)!, title: node.label || node.id, x, y: ((rows - nodes.length) / 2 + index) * stride, width, height: 60,
  }));
  const neighbours = [...column(left, 0), ...column(right, centerX + width + gap)];
  const positions = new Map(neighbours.map(node => [node.id, node]));
  const placed = new Map<string, number>();
  return {
    nodes: [{ id: ids.get(root)!, title: graph.entity.label || root, x: centerX, y: (rows - 1) * stride / 2 - (rootHeight - 60) / 2, width, height: rootHeight },
      ...neighbours],
    edges: graph.edges.map((edge, index) => {
      const neighbour = edgeNeighbour(edge);
      const position = positions.get(ids.get(neighbour)!)!;
      const ordinal = placed.get(neighbour) ?? 0;
      placed.set(neighbour, ordinal + 1);
      return {
        id: `e${String(index)}`, source: ids.get(edge.from)!, target: ids.get(edge.to)!, label: edge.both ? `${edge.label} ⇄` : edge.label,
        // Keep the label in the empty gap between columns, even when the router takes a vertical detour.
        labelBBox: { x: (position.x! + centerX + width) / 2, y: position.y! + 30 + (ordinal - (connectionsPerNeighbour.get(neighbour)! - 1) / 2) * 18 },
      };
    }),
  };
}

/** The archify document preserves the neighbourhood's nodes and connections in the renderer's own format. */
export async function archifyDocument(graph: DiagramGraph, language = 'en'): Promise<Record<string, unknown>> {
  const occurrences = likec4Occurrences(graph);
  const layout = archifyNeighbourhoodLayout(occurrences) ?? layoutOf(await likec4PictureOf(graph));
  if (layout === undefined) throw new Error(`${import.meta.filename}:1: the LikeC4 layout holds no "index" view, so archify has no picture to draw`);
  const nodes = new Map(occurrences.nodes.map((node, at) => [likec4Id(at), node]));
  const componentIds = new Map<string, string>();
  const components = layout.nodes.map((node, at) => {
    const own = nodes.get(node.id);
    const id = own === undefined ? `c${String(at)}` : `node_${likec4Name(own.id)}`;
    componentIds.set(node.id, id);
    const width = Math.round(node.width ?? 160);
    const full = own?.title ?? own?.kind ?? '';
    return {
      id,
      type: archifyType(at),
      label: node.title === undefined || node.title === '' ? node.id : node.title,
      // The whole path stands under a shortened name, so two files of one name read apart (madarch-64o5.96); a path
      // longer than the node can carry at the legible minimum is shortened here, and the whole path stays in the
      // node's hover title (see the forwarder).
      sublabel: full === '' ? '' : archifySublabel(full, width),

      pos: [Math.round(node.x ?? 0), Math.round(node.y ?? 0)],
      size: [width, Math.round(node.height ?? 60)],
    };
  });
  if (components.length === 0) throw new Error(`${import.meta.filename}:1: the laid-out view holds no node, and an archify document needs at least one`);
  const connections = layout.edges.map((edge, at) => {
    const from = componentIds.get(edge.source);
    const to = componentIds.get(edge.target);
    const label = typeof edge.label === 'string' && edge.label !== '' ? edge.label : undefined;
    return {
      ...(from === undefined || to === undefined ? {} : { id: `e${String(at)}`, from, to }),
      ...(label === undefined ? {} : { label }),
      ...(edge.labelBBox === undefined ? {} : { labelAt: [Math.round(edge.labelBBox.x), Math.round(edge.labelBBox.y)] }),
      route: 'auto' as const,
    };
  }).filter((one) => 'from' in one);
  const title = graph.entity.label || graph.entity.id;
  const locale = language.startsWith('ru') ? 'ru' : 'en';
  const number = new Intl.NumberFormat(locale);
  const nodeCount = number.format(graph.nodes.length);
  const edges = number.format(graph.edges.length);
  const subtitle = locale === 'ru' ? `Узлы: ${nodeCount} · Связи: ${edges}`
    : `${nodeCount} ${graph.nodes.length === 1 ? 'node' : 'nodes'} · ${edges} ${graph.edges.length === 1 ? 'relation' : 'relations'}`;
  return {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: { title, subtitle, locale, output: 'diagram.html' },
    components,
    connections,
  };
}

/**
 * Runs the vendored archify renderer (vendor/archify, unmodified) on one document and answers its self-contained page with
 * wiki frame sizing and a node-click forwarder appended. The renderer runs as its own process, and the whole call is bounded.
 * The folder it runs in is made where the run can still write (ALX-2962, ALX-3957): a temporary folder the task that
 * started the daemon named can be gone by the time a page draws, and `mkdtemp` there answers ENOENT. The environment the
 * scratch folder is chosen from is the caller's to name (the process's own when left out); the renderer still runs in
 * the process's environment.
 */
export async function renderArchify(document: Record<string, unknown>, graph: DiagramGraph | undefined, options: { timeoutMs?: number; started?: (pid: number, folder: string) => void; stopped?: () => void; env?: DraftEnv } = {}): Promise<string> {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const entry = document['diagram_type'] === 'erd' ? ARCHIFY_ERD_RENDERER : ARCHIFY_RENDERER;
  const vendor = archifyVendorFolder(process.env, entry);
  if (vendor === undefined) throw new Error(`the vendored archify renderer is missing: neither the checkout's vendor/archify nor the wiki app's dist/archify carries it (looked in ${archifyVendorCandidates().join(', ')})`);
  const folder = mkdtempSync(join(scratchBase(options.env ?? process.env), 'madarch-diagram-'));
  const timeout = options.timeoutMs ?? 30_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const input = join(folder, 'document.json');
    const output = join(folder, 'diagram.html');
    withSpanSync('fs.write', { 'file.path': input, 'file.bytes': Buffer.byteLength(JSON.stringify(document)) }, () => writeFileSync(input, JSON.stringify(document)));
    // The release binary carries the renderer inside its own bundle, which only its own process can open: the vendor
    // folder is laid beside the document, file by file, and the renderer runs from there (madarch-64o5.97). The same
    // layout serves a checkout's vendor tree, whose entry imports its sibling modules and reads its template.
    copyArchifyVendor(vendor, join(folder, 'archify'));
    const renderer = join(folder, 'archify', ...entry);
    // Prefer upstream's Node CLI for ERD. A standalone binary can run the same module with its embedded Bun runtime.
    const runtime = entry === ARCHIFY_ERD_RENDERER && Bun.embeddedFiles.length === 0 ? Bun.which('node', { PATH: process.env.PATH }) ?? process.execPath : process.execPath;
    const args = [renderer, input, output];
    const child = withSpanSync('process.run', { 'process.command': runtime, 'process.args': args, 'process.cwd': folder }, () =>
      Bun.spawn({ cmd: [runtime, ...args], cwd: folder, stdout: 'pipe', stderr: 'pipe', env: sanitizedStartupEnv({ ...process.env, BUN_BE_BUN: '1' }) }));
    options.started?.(child.pid, folder);
    const diagnostics = new Response(child.stderr).text().catch(() => '');
    void new Response(child.stdout).text().catch(() => undefined);
    const ended = await Promise.race([child.exited, new Promise<'deadline-expired'>((resolve) => { timer = setTimeout(() => resolve('deadline-expired'), timeout); })]);
    if (ended === 'deadline-expired') {
      child.kill('SIGKILL');
      throw new Error(`the archify renderer did not finish within ${String(timeout)} ms`);
    }
    if (ended !== 0) {
      const said = (await diagnostics).trim();
      throw new Error(`the archify renderer ended with ${String(ended)}: ${said === '' ? 'it said nothing' : said}`);
    }
    if (!existsSync(output)) throw new Error('the archify renderer wrote no page');
    const html = withSpanSync('fs.read', { 'file.path': output }, (span) => { const held = readFileSync(output, 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(held)); return held; });
    return graph === undefined ? html : forwarder(html, graph);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.stopped?.();
    withSpanSync('fs.remove', { 'file.path': folder }, () => rmSync(folder, { recursive: true, force: true }));
  }
}

// Keep the vendor page unchanged when opened on its own. The wiki frame keeps the controls and clips the existing
// camera, but fits the SVG into the space left by Archify's own chrome.
const archifyFrameFit = `<script>(function () {
  if (!window.frameElement?.classList.contains('dg-iframe')) return;
  const root = document.documentElement;
  const surface = document.querySelector('.diagram-container');
  const header = document.querySelector('.header');
  const style = document.createElement('style');
  style.textContent = \`
    html[data-madarch-frame]:not([data-embed="true"]) .container .diagram-container {
      overflow-x: hidden;
    }
    html[data-madarch-frame]:not([data-embed="true"]) .container .diagram-container > svg {
      width: 100%;
      min-width: 0;
      height: auto;
      max-height: var(--madarch-frame-svg-height);
    }
    html[data-madarch-frame][data-present="true"]:not([data-embed="true"]) .container .diagram-container > svg {
      height: 100%;
      min-height: 0;
      max-height: none;
    }
  \`;
  document.head.append(style);
  root.setAttribute('data-madarch-frame', '');
  function fit() {
    const css = getComputedStyle(surface);
    const chrome = surface.getBoundingClientRect().top + window.scrollY
      + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom)
      + parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth);
    surface.style.setProperty('--madarch-frame-svg-height', Math.max(0, innerHeight - chrome) + 'px');
  }
  fit();
  const observer = new ResizeObserver(() => requestAnimationFrame(fit));
  observer.observe(header);
  observer.observe(surface);
  window.addEventListener('resize', fit);
})();</script>`;

/** The rendered page with frame sizing and the press forwarded to the wiki. */
export function forwarder(html: string, graph: DiagramGraph): string {
  const links: Record<string, string> = {};
  const titles: Record<string, string> = {};
  for (const node of likec4Occurrences(graph).nodes) {
    if (node.href !== undefined) links[`node_${likec4Name(node.id)}`] = node.href;
    if (node.title !== undefined) titles[`node_${likec4Name(node.id)}`] = node.title;
  }
  // The press opens a node's page; a theme message paints the page from the kit's own tokens (madarch-64o5.96). The
  // renderer keeps its own layout and behaviour, and only its colours come from the wiki the frame stands in. A node
  // whose visible sublabel was shortened keeps its whole path in the passport detail and the SVG title.
  const focus = `node_${likec4Name(graph.entity.id)}`;
  return archifyFrame(html, { focus, links, titles });
}

export function appendToBody(html: string, content: string): string {
  const at = html.toLowerCase().lastIndexOf('</body>');
  return at < 0 ? html + content : html.slice(0, at) + content + html.slice(at);
}

export function archifyFrame(html: string, options: {
  focus?: string;
  links: Record<string, string>;
  titles?: Record<string, string>;
  fields?: Record<string, string[]>;
  cardLinks?: string[];
  unknownTo?: readonly string[];
}): string {
  const { focus = '', links, titles = {}, fields, cardLinks } = options;
  const erd = fields !== undefined;
  const script = `<script>(function(){var focusId=${JSON.stringify(focus)};var links=${JSON.stringify(links).replaceAll('<', '\\u003c')};var titles=${JSON.stringify(titles).replaceAll('<', '\\u003c')};for(var tid in titles){var detailNode=document.querySelector('[data-node-id="'+tid+'"]');if(detailNode){detailNode.setAttribute('data-node-sublabel',titles[tid]);var titleNode=detailNode.querySelector('title');if(titleNode)titleNode.textContent=titles[tid];}}function svgLink(node, children, href, label) {
    if (!href || children.length === 0) return;
    var anchor = document.createElementNS('http://www.w3.org/2000/svg', 'a');
    anchor.setAttribute('href', href);
    anchor.setAttribute('target', '_top');
    anchor.setAttribute('tabindex', '0');
    anchor.setAttribute('data-madarch-link', '');
    anchor.setAttribute('data-archify-drilldown', '');
    if (label) anchor.setAttribute('aria-label', label);
    node.insertBefore(anchor, children[0]);
    anchor.append(...children);
    // Archify's SVG capture listener still gets Enter first in trace mode.
    anchor.addEventListener('keydown', function(event) {
      if (event.key === 'Enter') event.stopPropagation();
    });
  }
  var fieldLinks=${JSON.stringify(fields ?? {}).replaceAll('<', '\\u003c')};
  var isErd=${erd};
  document.querySelectorAll('.diagram-container svg [data-node-id]').forEach(function(node) {
    var id = node.getAttribute('data-node-id');
    var children = Array.from(node.children);
    var title = node.querySelector('[data-node-label]');
    if (title && !title.closest('a')) svgLink(title, Array.from(title.childNodes), links[id], title.textContent);
    if (!isErd) return;
    children.filter(child => child.hasAttribute('data-er-row')).forEach(function(row) {
      svgLink(node, [row], fieldLinks[id]?.[Number(row.getAttribute('data-er-row'))], row.querySelector('.er-type')?.previousElementSibling?.textContent || row.textContent);
    });
  });
  for (var edgeId of ${JSON.stringify(options.unknownTo ?? []).replaceAll('<', '\\u003c')}) {
    document.querySelector('path[data-edge-id="' + edgeId + '"]')?.removeAttribute('marker-end');
  }
  if(parent!==window) document.addEventListener('click',function(event) {
    if(event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
    if(!(event.target instanceof Element) || event.target.closest('[data-just-panned="true"]')) return;
    var link=event.target.closest('a[data-madarch-link]');
    if(!link) return;
    event.preventDefault();
    parent.postMessage({madarch:'open',href:link.getAttribute('href')},location.origin);
  });
  window.addEventListener('message',function(event){var data=event.data||{};if(event.source!==parent||event.origin!==location.origin||data.madarch!=='theme'||!data.theme)return;var theme=data.theme;var paints={'--bg':theme.canvas,'--grid':theme.nodeBorder,'--canvas-dot':theme.nodeBorder,'--text':theme.nodeText,'--text-muted':theme.nodeMuted??theme.nodeText,'--text-dim':theme.edge,'--text-faint':theme.edge,'--panel':theme.canvas,'--panel-border':theme.nodeBorder,'--lane-fill':theme.canvas,'--lane-stroke':theme.nodeBorder,'--arrow':theme.edge,'--arrow-emphasis':theme.nodeText,'--mask':theme.canvas,'--accept-fill':theme.nodeFill,'--accept-stroke':theme.nodeBorder,'--frontend-fill':theme.nodeFill,'--frontend-stroke':theme.nodeBorder,'--backend-fill':theme.nodeFill,'--backend-stroke':theme.nodeBorder,'--database-fill':theme.nodeFill,'--database-stroke':theme.nodeBorder,'--cloud-fill':theme.nodeFill,'--cloud-stroke':theme.nodeBorder,'--security-fill':theme.nodeFill,'--security-stroke':theme.nodeBorder,'--messagebus-fill':theme.nodeFill,'--messagebus-stroke':theme.nodeBorder,'--external-fill':theme.nodeFill,'--external-stroke':theme.nodeBorder,'--toolbar-bg':theme.canvas,'--toolbar-border':theme.nodeBorder,'--toolbar-text':theme.nodeText,'--toolbar-menu-bg':theme.canvas};var root=document.documentElement;for(var name in paints){root.style.setProperty(name,paints[name]);}root.setAttribute('data-theme',theme.scheme==='dark'?'dark':'light');var focus=document.querySelector('[data-node-id="'+focusId+'"]');if(focus){focus.querySelectorAll('rect,path,polygon').forEach(function(shape){shape.style.fill=theme.focusFill;shape.style.stroke=theme.focusBorder;shape.style.strokeWidth='2';});}parent.postMessage({madarch:'themed'},location.origin);});})();</script>`;
  // Archify owns the outline and its interactions. Keep the controls readable when its responsive rail moves below.
  // The outline's own rule for that rail (`html[data-reader-rail="bottom"] .node-outline-item strong`, madarch's vendored
  // copy at assets/template.html:3291) weighs (0,2,2) and would win against the bare `.node-outline` classes, wrapping a
  // long name mid-word in the panel where the index moves below the picture: the override states the rail too.
  const outline = `<style>
    html[data-reader-rail="bottom"] .node-outline-group > ul {
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
    }
    .node-outline .node-outline-item {
      border: 1px solid var(--panel-border);
      border-radius: 999px;
    }
    html[data-reader-rail] .node-outline .node-outline-item strong,
    html[data-reader-rail] .node-outline .node-outline-item small {
      min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; word-break: normal;
    }
  </style><script>
    document.querySelectorAll('.node-outline-item').forEach(function (button) {
      var label = button.querySelector('strong');
      var detail = button.querySelector('small');
      button.title = [label?.textContent, detail?.textContent].filter(Boolean).join(' · ');
    });
  </script>`;
  if (!erd) return appendToBody(html, script + outline + archifyFrameFit);
  // Browser wiring only: Archify owns the SVG, its layout, card markup and the camera.
  const frame = `<script>(function () {
    var cardLinks = ${JSON.stringify(cardLinks ?? []).replaceAll('<', '\\u003c')};
    document.querySelectorAll('.cards .card li').forEach(function (item, index) {
      if (!cardLinks[index]) return;
      var link = document.createElement('a');
      link.href = cardLinks[index];
      link.textContent = item.textContent;
      link.target = '_top';
      link.setAttribute('data-madarch-link', '');
      item.replaceChildren(link);
    });
    if (parent === window) return;
    var container = document.querySelector('.container');
    document.documentElement.setAttribute('data-madarch-erd-frame', '');
    var resize = function () {
      parent.postMessage({ madarch: 'height', height: Math.ceil(container.getBoundingClientRect().bottom) }, location.origin);
    };
    new ResizeObserver(resize).observe(container);
    resize();
  })();</script>
  <style>
    html[data-madarch-erd-frame], html[data-madarch-erd-frame] body { min-height: 0; margin: 0; padding: 0; }
    html[data-madarch-erd-frame] { overflow-x: hidden; overflow-y: auto; }
    html[data-madarch-erd-frame] .container { width: 100%; max-width: none; box-sizing: border-box; padding: 0; }
    html[data-madarch-erd-frame] .toolbar,
    html[data-madarch-erd-frame] .container .header,
    html[data-madarch-erd-frame] .container .footer { display: none; }
    /* Archify's standalone reader floor follows innerHeight, which an embedded page reports to its parent. */
    html[data-madarch-erd-frame] .container .diagram-container { height: clamp(260px, 55vw, 510px); min-height: 0; overflow: hidden; box-sizing: border-box; }
    html[data-madarch-erd-frame] .container .diagram-container > svg { width: 100%; height: 100%; max-height: 100%; min-height: 0; min-width: 0; }
    html[data-madarch-erd-frame] .diagram-nav {
      box-sizing: border-box;
      flex-wrap: wrap;
      justify-content: flex-end;
      overflow: visible;
    }
    /* A phone cannot hold the bar in one row: it wraps, and a wrapped bar drawn over the picture covers the last row of
       table cards. Below the width at which archify reserves room for its own bar, the frame docks it under the drawing
       instead: the picture takes the height the bar leaves, and the bar covers nothing (madarch-47vw.53). */
    @media (max-width: 720px) {
      html[data-madarch-erd-frame]:not([data-present="true"]) .container .diagram-container {
        display: flex;
        flex-direction: column;
        height: clamp(340px, 100vw, 510px);
        padding: 0.5rem;
        gap: 0.25rem;
      }
      html[data-madarch-erd-frame]:not([data-present="true"]) .container .diagram-container > svg {
        flex: 1 1 auto;
        height: auto;
        max-height: none;
      }
      html[data-madarch-erd-frame]:not([data-present="true"]) .diagram-nav {
        position: static;
        flex: none;
        align-self: flex-end;
        max-width: 100%;
        margin: 0;
      }
    }
    /* The frame measures this page's own container and hands the height to the wiki. Archify's viewer chrome toggles its
       stage rail while it probes, and the rail's compact spacing must never move that measurement: the page keeps the
       roomy geometry it has with the rail off, so a probe cannot grow or shrink the frame and the wiki's own resize
       answer cannot start the height loop again (ALX-2962). */
    @media (min-width: 768px) and (max-height: 920px) {
      html[data-madarch-erd-frame] body,
      html[data-madarch-erd-frame][data-nav-stage-rail="true"] body { padding-block: 0; }
      html[data-madarch-erd-frame] .cards,
      html[data-madarch-erd-frame][data-nav-stage-rail="true"] .cards { margin-top: 0.75rem; }
    }
    /* «На весь экран» draws the page at the dialog's own height; the page's presentation stage already fills its
       viewport, so the compact fixed height stands aside. */
    html[data-madarch-erd-frame][data-present="true"] .container .diagram-container { height: auto; min-height: 0; }
    html[data-madarch-erd-frame] [data-er-row] { cursor: pointer; pointer-events: bounding-box; }
    html[data-madarch-erd-frame] a[data-madarch-link]:focus-visible { outline: 2px solid currentColor; }
    html[data-madarch-erd-frame] .cards a { color: var(--text); text-decoration: underline; }
  </style>`;
  return appendToBody(html, script + outline + frame);
}
