import { record } from "@madarch/contract-ui";
import type { CatalogRelation } from "./presentation.ts";

export interface CatalogDependencyEndpoint {
  readonly id: string;
  readonly label: string;
  readonly direction?: "forward" | "inverse";
  readonly from: readonly string[];
  readonly to: readonly string[];
}
interface DiagramEntry {
  readonly prefix: string;
  readonly label: string;
  readonly endpoints?: readonly CatalogDependencyEndpoint[];
}
export interface DependencyGraphPage {
  readonly source: string;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly layers: number;
}
type Edge = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly direction: "forward" | "inverse";
};
const PAGE_NODES = 16;
const PAGE_EDGES = 36;
const MAX_LABEL = 48;
const kindName = (raw: string) => raw.split(".").pop() || raw;
const listOf = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map(kindName) : [];

const ESCAPES = new Set('#"<>&%`');

function quote(raw: string): string {
  const cut = raw.length > MAX_LABEL ? `${raw.slice(0, MAX_LABEL - 1)}…` : raw;
  let escaped = "";
  for (let i = 0; i < cut.length; i += 1) {
    const ch = cut[i] ?? "";
    const code = cut.charCodeAt(i);
    escaped += code < 32 || code === 127 ? " " : ESCAPES.has(ch) ? `#${String(code)};` : ch;
  }
  return `"${escaped}"`;
}

export function parseEndpoints(
  schema: Record<string, unknown>,
  relations: readonly CatalogRelation[],
): readonly CatalogDependencyEndpoint[] {
  const raw = record(record(schema.relations)?.endpoints) ?? {};
  const byId = new Map<string, CatalogRelation>();
  for (const rel of relations) {
    const existing = byId.get(rel.id);
    if (!existing || (existing.direction === "inverse" && rel.direction === "forward")) {
      byId.set(rel.id, rel);
    }
  }
  return Object.entries(raw).flatMap(([id, pair]) => {
    if (!Array.isArray(pair)) return [];
    const [from, to] = [listOf(pair[0]), listOf(pair[1])];
    const rel = byId.get(id);
    return from.length && to.length
      ? [{ id, label: rel?.label ?? id, direction: rel?.direction ?? "forward", from, to }]
      : [];
  });
}

const edgesOf = (ep: CatalogDependencyEndpoint, known: ReadonlyMap<string, DiagramEntry>): Edge[] =>
  ep.from
    .filter((from) => known.has(from))
    .flatMap((from) =>
      ep.to
        .filter((to) => to !== from && known.has(to))
        .map((to) => ({ id: ep.id, from, to, label: ep.label, direction: ep.direction ?? "forward" })),
    );

function collectEdges(all: readonly DiagramEntry[], known: ReadonlyMap<string, DiagramEntry>): Edge[] {
  const seen = new Map<string, Edge>();
  for (const e of all.flatMap((entry) => (entry.endpoints ?? []).flatMap((ep) => edgesOf(ep, known)))) {
    const key = `${e.from}\0${e.to}\0${e.id}`;
    const existing = seen.get(key);
    if (!existing || (existing.direction === "inverse" && e.direction === "forward")) {
      seen.set(key, e);
    }
  }
  return [...seen.values()].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.id.localeCompare(b.id),
  );
}

function countLayers(nodes: readonly DiagramEntry[], edges: readonly Edge[]): number {
  const depth = new Map(nodes.map((n) => [n.prefix, 0]));
  for (let i = 0; i < nodes.length; i += 1) {
    let changed = false;
    for (const e of edges) {
      const next = Math.min(nodes.length, (depth.get(e.from) ?? 0) + 1);
      if ((depth.get(e.to) ?? 0) < next) {
        depth.set(e.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return Math.max(0, ...depth.values()) + 1;
}

function safeClickHref(raw: string | undefined): string | undefined {
  if (!raw || /["\s\\<>`]/u.test(raw)) return undefined;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 32 || code === 127) return undefined;
  }
  return /^(?:#|\/(?!\/))/u.test(raw) ? raw : undefined;
}

function toPage(
  nodes: readonly DiagramEntry[],
  edges: readonly Edge[],
  resolveHref?: (prefix: string) => string | undefined,
): DependencyGraphPage {
  const ids = new Map(nodes.map((n, i) => [n.prefix, `n${String(i)}`]));
  const nodeLines = nodes.map((n) => `  ${ids.get(n.prefix) ?? ""}[${quote(n.label)}]`);
  const edgeLines = edges.map((e) => `  ${ids.get(e.from) ?? ""} -->|${quote(e.label)}| ${ids.get(e.to) ?? ""}`);
  const clickLines = nodes.flatMap((n) => {
    const id = ids.get(n.prefix);
    const href = safeClickHref(resolveHref?.(n.prefix));
    return id && href ? [`  click ${id} href "${href}" ${quote(n.label)} _self`] : [];
  });
  return {
    source: ["flowchart LR", ...nodeLines, ...edgeLines, ...clickLines].join("\n"),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    layers: countLayers(nodes, edges),
  };
}

export function buildDependencyPages(
  visible: readonly DiagramEntry[],
  all: readonly DiagramEntry[],
  resolveHref?: (prefix: string) => string | undefined,
): readonly DependencyGraphPage[] {
  if (!visible.length) return [];
  const byPrefix = new Map(all.map((e) => [e.prefix, e]));
  const visibleSet = new Set(visible.map((e) => e.prefix));
  const edges = collectEdges(all, byPrefix).filter((e) => visibleSet.has(e.from) || visibleSet.has(e.to));
  if (!edges.length) return [];
  const pages: DependencyGraphPage[] = [];
  let nodes = new Map<string, DiagramEntry>();
  let chunk: Edge[] = [];
  const flush = () => {
    if (nodes.size) pages.push(toPage([...nodes.values()], chunk, resolveHref));
    nodes = new Map();
    chunk = [];
  };
  for (const e of edges) {
    if (nodes.size + Number(!nodes.has(e.from)) + Number(!nodes.has(e.to)) > PAGE_NODES || chunk.length >= PAGE_EDGES)
      flush();
    const [from, to] = [byPrefix.get(e.from), byPrefix.get(e.to)];
    if (from) nodes.set(e.from, from);
    if (to) nodes.set(e.to, to);
    chunk.push(e);
  }
  flush();
  return pages;
}
