import {
  readPresentation,
  record,
  relationSources,
  resolveRelationLabel,
  type UiPresentation,
  type UiRelationSourceMap,
} from "@madarch/contract-ui";
import { operationRegistry, type OperationContext, type OperationDescriptor } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { catalogDependenciesInput } from "./catalog-dependencies.operation-schemas.ts";
import { presetViews } from "./entities.ts";

type Dictionaries = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface CatalogDependencyEndpointInput {
  readonly id: string;
  readonly label: string;
  readonly direction?: "forward" | "inverse";
  readonly from: readonly string[];
  readonly to: readonly string[];
}

export interface CatalogDependencyTypeInput {
  readonly prefix: string;
  readonly listOp?: string;
  readonly label: string;
  readonly areaId: string;
  readonly areaLabel: string;
  readonly areaOrder?: number;
  readonly endpoints: readonly CatalogDependencyEndpointInput[];
}

export interface CatalogDependencyOptions {
  readonly scope?: string;
  readonly expandedGroups?: readonly string[];
  readonly locale?: "ru" | "en";
  readonly visiblePrefixes?: readonly string[];
}

export interface CatalogDependencyNode {
  readonly id: string;
  readonly renderId: string;
  readonly kind: "type" | "group";
  readonly label: string;
  readonly areaId: string;
  readonly areaLabel: string;
  readonly prefix?: string;
  readonly listOp?: string;
  readonly typeCount?: number;
  readonly expanded?: boolean;
  readonly memberPrefixes?: readonly string[];
}

export interface CatalogDependencyGroup {
  readonly id: string;
  readonly renderId: string;
  readonly areaId: string;
  readonly label: string;
  readonly areaLabel: string;
  readonly typeCount: number;
  readonly expanded: boolean;
  readonly memberPrefixes: readonly string[];
}

export interface CatalogDependencyEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly fromRenderId: string;
  readonly toRenderId: string;
  readonly label: string;
  readonly relationIds: readonly string[];
  readonly count: number;
}

export interface CatalogDependencyEngineSource {
  readonly id: "likec4" | "mermaid" | "archify";
  readonly label: string;
  readonly format: "likec4" | "mermaid" | "archify";
  readonly source: string;
}

export interface CatalogDependencySummary {
  readonly nodeCount: number;
  readonly typeCount: number;
  readonly groupCount: number;
  readonly areaCount: number;
  readonly edgeCount: number;
  readonly layers: number;
}

export interface CatalogDependencyResult {
  readonly scope: string;
  readonly expandedGroups: readonly string[];
  readonly locale: "ru" | "en";
  readonly summary: CatalogDependencySummary;
  readonly engines: readonly CatalogDependencyEngineSource[];
  readonly nodes: readonly CatalogDependencyNode[];
  readonly groups: readonly CatalogDependencyGroup[];
  readonly edges: readonly CatalogDependencyEdge[];
}

interface RawEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly direction: "forward" | "inverse";
}

interface AreaBucket {
  readonly id: string;
  readonly label: string;
  readonly order: number;
  readonly types: CatalogDependencyTypeInput[];
}

interface CatalogPresetArea {
  readonly id: string;
  readonly sections: Readonly<Record<string, readonly string[]>>;
}

interface CatalogPresetConfig {
  readonly presentation?: { readonly namespace?: string; readonly locales?: Dictionaries };
  readonly areas?: readonly CatalogPresetArea[];
}

interface GraphDraft {
  readonly usedIds: Set<string>;
  readonly nodes: CatalogDependencyNode[];
  readonly groups: CatalogDependencyGroup[];
  readonly prefixToNodeId: Map<string, string>;
}

const MERMAID_ESCAPES = new Set([`"`, "#", "<", ">", "[", "]", "{", "}", "(", ")", "|", ";", "\\"]);
const MAX_LABEL = 64;
const ruPlural = new Intl.PluralRules("ru");
const enPlural = new Intl.PluralRules("en");

function dictValue(dict: Readonly<Record<string, string>> | undefined, key: string): string | undefined {
  if (!dict || !Object.hasOwn(dict, key)) return undefined;
  const val = dict[key];
  return val?.trim() ? val : undefined;
}

function pickLabel(locales: Dictionaries | undefined, locale: "ru" | "en", key: string): string | undefined {
  return dictValue(locales?.[locale], key) ?? dictValue(locales?.en, key);
}

export function formatTypeCount(count: number, locale: "ru" | "en"): string {
  if (locale === "ru") {
    const form = ruPlural.select(count);
    const word = form === "one" ? "тип" : form === "few" ? "типа" : "типов";
    return `${String(count)} ${word}`;
  }
  const word = enPlural.select(count) === "one" ? "type" : "types";
  return `${String(count)} ${word}`;
}

export function formatGroupLabel(areaLabel: string, count: number, locale: "ru" | "en"): string {
  return `${areaLabel} · ${formatTypeCount(count, locale)}`;
}

function normalizeScope(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed === "all" ? "" : trimmed;
}

function normalizeExpandedSet(expanded: readonly string[] | undefined): Set<string> {
  const set = new Set<string>();
  for (const raw of expanded ?? []) {
    const trimmed = raw.trim();
    if (trimmed) set.add(trimmed.startsWith("group:") ? trimmed.slice(6) : trimmed);
  }
  return set;
}

function safeRenderId(prefix: "t" | "g", raw: string, used: Set<string>): string {
  const base = `${prefix}_${raw.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+|_+$/g, "") || "item"}`;
  let candidate = base;
  for (let n = 2; used.has(candidate); n += 1) candidate = `${base}_${String(n)}`;
  used.add(candidate);
  return candidate;
}

function mermaidQuote(raw: string): string {
  const flat = raw.replace(/[\r\n]+/g, " ").trim();
  const cut = flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL - 1)}…` : flat;
  let out = "";
  for (let i = 0; i < cut.length; i += 1) {
    const ch = cut[i] ?? "";
    const code = cut.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : MERMAID_ESCAPES.has(ch) ? `#${String(code)};` : ch;
  }
  return `"${out}"`;
}

function likec4Quote(raw: string): string {
  const flat = raw
    .replace(/[\r\n]+/g, " ")
    .trim()
    .replace(/\\/g, "\\\\")
    .replace(/\x27/g, "\\\x27");
  return `\x27${flat}\x27`;
}

function expandEndpoint(ep: CatalogDependencyEndpointInput, known: ReadonlySet<string>): RawEdge[] {
  const direction = ep.direction ?? "forward";
  return ep.from
    .filter((from) => known.has(from))
    .flatMap((from) =>
      ep.to
        .filter((to) => to !== from && known.has(to))
        .map((to) => ({ id: ep.id, from, to, label: ep.label, direction })),
    );
}

function collectRawEdges(types: readonly CatalogDependencyTypeInput[]): RawEdge[] {
  const known = new Set(types.map((t) => t.prefix));
  const seen = new Map<string, RawEdge>();
  for (const edge of types.flatMap((entry) => entry.endpoints.flatMap((ep) => expandEndpoint(ep, known)))) {
    const key = `${edge.from}\0${edge.to}\0${edge.id}`;
    const existing = seen.get(key);
    if (!existing || (existing.direction === "inverse" && edge.direction === "forward")) {
      seen.set(key, edge);
    }
  }
  return [...seen.values()].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.id.localeCompare(b.id),
  );
}

function countLayers(nodes: readonly CatalogDependencyNode[], edges: readonly CatalogDependencyEdge[]): number {
  if (!nodes.length) return 0;
  const depth = new Map(nodes.map((n) => [n.id, 0]));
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

function aggregateEdgeLabel(labels: readonly string[], count: number): string {
  const unique = [...new Set(labels.filter((item) => item.trim().length > 0))];
  const first = unique[0] ?? "";
  const second = unique[1] ?? "";
  if (!unique.length) return String(count);
  if (unique.length === 1) return count > 1 ? `${first} (${String(count)})` : first;
  if (unique.length === 2) return `${first}, ${second}`;
  return `${first}, ${second} +${String(unique.length - 2)}`;
}

interface EdgeBucket {
  readonly from: string;
  readonly to: string;
  readonly labels: string[];
  readonly relationIds: Set<string>;
  count: number;
}

function addEdgeToBucket(buckets: Map<string, EdgeBucket>, from: string, to: string, edge: RawEdge): void {
  const key = `${from}\0${to}`;
  const existing = buckets.get(key);
  if (existing) {
    existing.labels.push(edge.label);
    existing.relationIds.add(edge.id);
    existing.count += 1;
    return;
  }
  buckets.set(key, { from, to, labels: [edge.label], relationIds: new Set([edge.id]), count: 1 });
}

function aggregateEdges(
  rawEdges: readonly RawEdge[],
  prefixToNodeId: ReadonlyMap<string, string>,
  nodeById: ReadonlyMap<string, CatalogDependencyNode>,
): CatalogDependencyEdge[] {
  const buckets = new Map<string, EdgeBucket>();
  for (const edge of rawEdges) {
    const from = prefixToNodeId.get(edge.from);
    const to = prefixToNodeId.get(edge.to);
    if (from && to && from !== to) addEdgeToBucket(buckets, from, to, edge);
  }
  return [...buckets.values()]
    .flatMap((bucket) => {
      const fromNode = nodeById.get(bucket.from);
      const toNode = nodeById.get(bucket.to);
      if (!fromNode || !toNode) return [];
      return [
        {
          id: `${bucket.from}->${bucket.to}`,
          from: bucket.from,
          to: bucket.to,
          fromRenderId: fromNode.renderId,
          toRenderId: toNode.renderId,
          label: aggregateEdgeLabel(bucket.labels, bucket.count),
          relationIds: [...bucket.relationIds].sort(),
          count: bucket.count,
        },
      ];
    })
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

function expandedGroupsMap(groups: readonly CatalogDependencyGroup[]) {
  return new Map(groups.filter((g) => g.expanded).map((g) => [g.areaId, g]));
}

function buildMermaidSource(
  nodes: readonly CatalogDependencyNode[],
  groups: readonly CatalogDependencyGroup[],
  edges: readonly CatalogDependencyEdge[],
): string {
  const expanded = expandedGroupsMap(groups);
  const lines = ["flowchart LR"];
  const emitted = new Set<string>();
  for (const group of expanded.values()) {
    const members = nodes.filter((n) => n.kind === "type" && n.areaId === group.areaId);
    if (!members.length) continue;
    lines.push(`  subgraph ${group.renderId}[${mermaidQuote(group.label)}]`);
    for (const node of members) {
      lines.push(`    ${node.renderId}[${mermaidQuote(node.label)}]`);
      emitted.add(node.id);
    }
    lines.push("  end");
  }
  for (const node of nodes.filter((n) => !emitted.has(n.id))) {
    const shape = node.kind === "group" ? `[[${mermaidQuote(node.label)}]]` : `[${mermaidQuote(node.label)}]`;
    lines.push(`  ${node.renderId}${shape}`);
  }
  for (const edge of edges) {
    lines.push(`  ${edge.fromRenderId} -->|${mermaidQuote(edge.label)}| ${edge.toRenderId}`);
  }
  return lines.join("\n");
}

function likec4ModelLines(
  nodes: readonly CatalogDependencyNode[],
  expanded: ReadonlyMap<string, CatalogDependencyGroup>,
): string[] {
  const lines: string[] = [];
  const emitted = new Set<string>();
  for (const group of expanded.values()) {
    const members = nodes.filter((n) => n.kind === "type" && n.areaId === group.areaId);
    if (!members.length) continue;
    lines.push(`  ${group.renderId} = area ${likec4Quote(group.label)} {`);
    for (const node of members) {
      lines.push(`    ${node.renderId} = type ${likec4Quote(node.label)}`);
      emitted.add(node.id);
    }
    lines.push("  }");
  }
  for (const node of nodes.filter((n) => !emitted.has(n.id))) {
    lines.push(`  ${node.renderId} = ${node.kind === "group" ? "area" : "type"} ${likec4Quote(node.label)}`);
  }
  return lines;
}

function buildLikeC4Source(
  nodes: readonly CatalogDependencyNode[],
  groups: readonly CatalogDependencyGroup[],
  edges: readonly CatalogDependencyEdge[],
  title: string,
): string {
  const expanded = expandedGroupsMap(groups);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const refOf = (nodeId: string, renderId: string) => {
    const node = byId.get(nodeId);
    const parent = node?.kind === "type" ? expanded.get(node.areaId) : undefined;
    return parent ? `${parent.renderId}.${renderId}` : renderId;
  };
  const modelLines = likec4ModelLines(nodes, expanded);
  const edgeLines = edges.map(
    (e) => `  ${refOf(e.from, e.fromRenderId)} -> ${refOf(e.to, e.toRenderId)} ${likec4Quote(e.label)}`,
  );
  return [
    "specification {",
    "  element area",
    "  element type",
    "}",
    "model {",
    ...modelLines,
    ...edgeLines,
    "}",
    "views {",
    "  view index {",
    `    title ${likec4Quote(title)}`,
    "    include *",
    "  }",
    "}",
  ].join("\n");
}

const ARCHIFY_COMPONENT_WIDTH = 220;
const ARCHIFY_COMPONENT_LABEL_MAX = Math.floor((ARCHIFY_COMPONENT_WIDTH + 8) / 6.6);
const ARCHIFY_COMPONENT_SUBLABEL_MAX = Math.floor((ARCHIFY_COMPONENT_WIDTH - 8) / 3.6);

function fitArchifyText(value: string, maxChars: number): { readonly text: string; readonly truncated: boolean } {
  const clean = value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return { text: clean, truncated: false };
  let head = chars.slice(0, Math.max(1, maxChars - 1)).join("");
  const minBreak = Math.floor(head.length * 0.7);
  const boundary = Math.max(head.lastIndexOf(" "), head.lastIndexOf("/"), head.lastIndexOf("-"), head.lastIndexOf("_"));
  if (boundary >= minBreak) head = head.slice(0, boundary);
  const trimmed = head.replace(/[\s,.;:/\\_-]+$/u, "");
  return { text: `${trimmed || head}…`, truncated: true };
}

function archifyComponents(
  nodes: readonly CatalogDependencyNode[],
  groups: readonly CatalogDependencyGroup[],
  locale: "ru" | "en",
) {
  const expanded = expandedGroupsMap(groups);
  const groupEntries = [...expanded.values()]
    .filter((group) => nodes.some((n) => n.kind === "type" && n.areaId === group.areaId))
    .map((group) => ({
      id: group.renderId,
      type: "cloud",
      label: group.label,
      sublabel: locale === "ru" ? "Свернуть группу" : "Collapse group",
    }));
  const nodeEntries = nodes.map((node) => ({
    id: node.renderId,
    type: node.kind === "group" ? "cloud" : "backend",
    label: node.label,
    sublabel: node.kind === "group" ? (locale === "ru" ? "Область каталога" : "Catalog area") : node.areaLabel,
  }));
  const allEntries = [...groupEntries, ...nodeEntries];
  const cols = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, allEntries.length))));
  return allEntries.map((entry, index) => {
    const fittedLabel = fitArchifyText(entry.label, ARCHIFY_COMPONENT_LABEL_MAX);
    const fittedSublabel = fitArchifyText(entry.sublabel, ARCHIFY_COMPONENT_SUBLABEL_MAX);
    const cleanLabel = entry.label
      .replace(/[\r\n\t]+/g, " ")
      .replace(/ {2,}/g, " ")
      .trim();
    return {
      ...entry,
      label: fittedLabel.text,
      sublabel: fittedSublabel.text,
      ...(fittedLabel.truncated && cleanLabel.length > 0 ? { explanation: cleanLabel.slice(0, 1200) } : {}),
      pos: [(index % cols) * 280, Math.floor(index / cols) * 140],
      size: [ARCHIFY_COMPONENT_WIDTH, 68],
    };
  });
}

function buildArchifySource(
  nodes: readonly CatalogDependencyNode[],
  groups: readonly CatalogDependencyGroup[],
  edges: readonly CatalogDependencyEdge[],
  title: string,
  locale: "ru" | "en",
): string {
  const components = archifyComponents(nodes, groups, locale);
  const connections = edges.map((edge, index) => ({
    id: `e${String(index)}`,
    from: edge.fromRenderId,
    to: edge.toRenderId,
    label: edge.label,
    route: "auto",
  }));
  const subtitle =
    locale === "ru"
      ? `Узлы: ${String(nodes.length)} · Связи: ${String(connections.length)}`
      : `${String(nodes.length)} nodes · ${String(connections.length)} links`;
  return JSON.stringify({
    schema_version: 1,
    diagram_type: "architecture",
    meta: { title, subtitle, locale, output: "diagram.html" },
    components,
    connections,
  });
}

function sortAreas(types: readonly CatalogDependencyTypeInput[]): AreaBucket[] {
  const areas = new Map<string, AreaBucket>();
  for (const entry of types) {
    const existing = areas.get(entry.areaId);
    if (existing) existing.types.push(entry);
    else {
      areas.set(entry.areaId, {
        id: entry.areaId,
        label: entry.areaLabel,
        order: entry.areaOrder ?? Number.MAX_SAFE_INTEGER,
        types: [entry],
      });
    }
  }
  return [...areas.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

function addTypeNode(entry: CatalogDependencyTypeInput, draft: GraphDraft): void {
  const id = `type:${entry.prefix}`;
  draft.nodes.push({
    id,
    renderId: safeRenderId("t", entry.prefix, draft.usedIds),
    kind: "type",
    label: entry.label,
    areaId: entry.areaId,
    areaLabel: entry.areaLabel,
    prefix: entry.prefix,
    ...(entry.listOp ? { listOp: entry.listOp } : {}),
  });
  draft.prefixToNodeId.set(entry.prefix, id);
}

function addCollapsedGroupNode(area: AreaBucket, locale: "ru" | "en", draft: GraphDraft): void {
  const id = `group:${area.id}`;
  const renderId = safeRenderId("g", area.id, draft.usedIds);
  const label = formatGroupLabel(area.label, area.types.length, locale);
  const memberPrefixes = area.types.map((t) => t.prefix).sort();
  draft.nodes.push({
    id,
    renderId,
    kind: "group",
    label,
    areaId: area.id,
    areaLabel: area.label,
    typeCount: area.types.length,
    expanded: false,
    memberPrefixes,
  });
  draft.groups.push({
    id,
    renderId,
    areaId: area.id,
    label,
    areaLabel: area.label,
    typeCount: area.types.length,
    expanded: false,
    memberPrefixes,
  });
  for (const t of area.types) draft.prefixToNodeId.set(t.prefix, id);
}

function addExpandedGroupMeta(area: AreaBucket, locale: "ru" | "en", draft: GraphDraft): void {
  draft.groups.push({
    id: `group:${area.id}`,
    renderId: safeRenderId("g", area.id, draft.usedIds),
    areaId: area.id,
    label: formatGroupLabel(area.label, area.types.length, locale),
    areaLabel: area.label,
    typeCount: area.types.length,
    expanded: true,
    memberPrefixes: area.types.map((t) => t.prefix).sort(),
  });
}

function populateAllAreas(
  scopedPool: readonly CatalogDependencyTypeInput[],
  rawEdges: readonly RawEdge[],
  expandedSet: ReadonlySet<string>,
  locale: "ru" | "en",
  draft: GraphDraft,
): RawEdge[] {
  const allowed = new Set(scopedPool.map((t) => t.prefix));
  for (const area of sortAreas(scopedPool)) {
    if (!expandedSet.has(area.id) || area.types.length === 0) {
      addCollapsedGroupNode(area, locale, draft);
      continue;
    }
    addExpandedGroupMeta(area, locale, draft);
    for (const t of [...area.types].sort((a, b) => a.label.localeCompare(b.label))) addTypeNode(t, draft);
  }
  return rawEdges.filter((e) => allowed.has(e.from) && allowed.has(e.to));
}

function populateExternalArea(
  area: AreaBucket,
  expandedSet: ReadonlySet<string>,
  locale: "ru" | "en",
  draft: GraphDraft,
): void {
  if (area.types.length > 1 && !expandedSet.has(area.id)) {
    addCollapsedGroupNode(area, locale, draft);
    return;
  }
  if (area.types.length > 1) addExpandedGroupMeta(area, locale, draft);
  for (const t of [...area.types].sort((a, b) => a.label.localeCompare(b.label))) addTypeNode(t, draft);
}

function populateSingleArea(
  allTypes: readonly CatalogDependencyTypeInput[],
  scopedPool: readonly CatalogDependencyTypeInput[],
  rawEdges: readonly RawEdge[],
  scope: string,
  expandedSet: ReadonlySet<string>,
  locale: "ru" | "en",
  draft: GraphDraft,
): RawEdge[] {
  const byPrefix = new Map(allTypes.map((t) => [t.prefix, t]));
  const focusTypes = scopedPool.filter((t) => t.areaId === scope);
  const focusSet = new Set(focusTypes.map((t) => t.prefix));
  const relevantEdges = rawEdges.filter((e) => focusSet.has(e.from) || focusSet.has(e.to));
  for (const t of [...focusTypes].sort((a, b) => a.label.localeCompare(b.label))) addTypeNode(t, draft);
  const external = new Map<string, CatalogDependencyTypeInput>();
  for (const prefix of relevantEdges.flatMap((e) => [e.from, e.to]).filter((p) => !focusSet.has(p))) {
    const entry = byPrefix.get(prefix);
    if (entry) external.set(prefix, entry);
  }
  for (const area of sortAreas([...external.values()])) {
    populateExternalArea(area, expandedSet, locale, draft);
  }
  return relevantEdges;
}

function diagramTitle(allTypes: readonly CatalogDependencyTypeInput[], scope: string, locale: "ru" | "en"): string {
  const base = locale === "ru" ? "Диаграмма зависимостей типов" : "Type dependency diagram";
  const scopeLabel = !scope
    ? locale === "ru"
      ? "Все области"
      : "All areas"
    : (allTypes.find((t) => t.areaId === scope)?.areaLabel ?? scope);
  return `${base} · ${scopeLabel}`;
}

export function buildCatalogDependencyDiagram(
  allTypes: readonly CatalogDependencyTypeInput[],
  options: CatalogDependencyOptions = {},
): CatalogDependencyResult {
  const locale = options.locale === "en" ? "en" : "ru";
  const scope = normalizeScope(options.scope);
  const isAllAreas = scope === "";
  const expandedSet = normalizeExpandedSet(options.expandedGroups);
  const filter = options.visiblePrefixes !== undefined ? new Set(options.visiblePrefixes) : undefined;
  const scopedPool = filter ? allTypes.filter((t) => filter.has(t.prefix)) : allTypes;
  const draft: GraphDraft = { usedIds: new Set(), nodes: [], groups: [], prefixToNodeId: new Map() };
  const rawEdges = collectRawEdges(allTypes);
  const relevantEdges = isAllAreas
    ? populateAllAreas(scopedPool, rawEdges, expandedSet, locale, draft)
    : populateSingleArea(allTypes, scopedPool, rawEdges, scope, expandedSet, locale, draft);
  const nodeById = new Map(draft.nodes.map((n) => [n.id, n]));
  const edges = aggregateEdges(relevantEdges, draft.prefixToNodeId, nodeById);
  const title = diagramTitle(allTypes, scope, locale);
  return {
    scope,
    expandedGroups: [...expandedSet].sort(),
    locale,
    summary: summarizeDiagram(draft.nodes, edges),
    engines: diagramEngines(draft, edges, title, locale),
    nodes: draft.nodes,
    groups: draft.groups,
    edges,
  };
}

function summarizeDiagram(
  nodes: readonly CatalogDependencyNode[],
  edges: readonly CatalogDependencyEdge[],
): CatalogDependencySummary {
  const typeCount = nodes.filter(({ kind }) => kind === "type").length;
  return {
    nodeCount: nodes.length,
    typeCount,
    groupCount: nodes.length - typeCount,
    areaCount: new Set(nodes.map(({ areaId }) => areaId)).size,
    edgeCount: edges.length,
    layers: countLayers(nodes, edges),
  };
}

function diagramEngines(
  draft: GraphDraft,
  edges: readonly CatalogDependencyEdge[],
  title: string,
  locale: "ru" | "en",
): readonly CatalogDependencyEngineSource[] {
  return [
    {
      id: "likec4",
      label: "LikeC4",
      format: "likec4",
      source: buildLikeC4Source(draft.nodes, draft.groups, edges, title),
    },
    {
      id: "mermaid",
      label: "Mermaid",
      format: "mermaid",
      source: buildMermaidSource(draft.nodes, draft.groups, edges),
    },
    {
      id: "archify",
      label: "Archify",
      format: "archify",
      source: buildArchifySource(draft.nodes, draft.groups, edges, title, locale),
    },
  ];
}

function findAreaPlacement(opName: string, areas: readonly CatalogPresetArea[]) {
  for (const [areaOrder, area] of areas.entries()) {
    if (Object.values(area.sections).some((ops) => ops.includes(opName))) return { area, areaOrder };
  }
  return undefined;
}

function fallbackPlacement(op: OperationDescriptor, areaCount: number, locale: "ru" | "en") {
  const space = op.collection?.space.trim();
  if (!areaCount && space) return { areaId: `space:${space}`, areaOrder: 0, areaLabel: space };
  return { areaId: "other", areaOrder: areaCount, areaLabel: locale === "ru" ? "Другое" : "Other" };
}

function resolvePlacement(op: OperationDescriptor, config: CatalogPresetConfig, locale: "ru" | "en") {
  const areas = config.areas ?? [];
  const found = findAreaPlacement(op.name, areas);
  if (!found) return fallbackPlacement(op, areas.length, locale);
  return {
    areaId: found.area.id,
    areaOrder: found.areaOrder,
    areaLabel: pickLabel(config.presentation?.locales, locale, `catalog-area-${found.area.id}`) ?? found.area.id,
  };
}

function kindSuffix(raw: string): string {
  const parts = raw.split(".");
  return parts[parts.length - 1] || raw;
}

interface CatalogRelations {
  readonly pairs: readonly Omit<CatalogDependencyEndpointInput, "label" | "direction">[];
  readonly exact: readonly {
    readonly id: string;
    readonly to: string;
    readonly labels: Readonly<Partial<Record<"en" | "ru", string>>>;
  }[];
}

function endpointTypes(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").map(kindSuffix) : [];
}

function firstLabel(labels: ReturnType<typeof record>, locale: "en" | "ru"): string | undefined {
  const value = labels?.[locale];
  return Array.isArray(value) && typeof value[0] === "string" ? value[0] : undefined;
}

function decodeExactRelations(relations: ReturnType<typeof record>): CatalogRelations["exact"] {
  const value = relations?.exact;
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const edge = record(raw);
    if (typeof edge?.relation !== "string" || typeof edge.to !== "string") return [];
    const labels = record(edge.labels);
    const en = firstLabel(labels, "en");
    const ru = firstLabel(labels, "ru");
    return [
      { id: edge.relation, to: edge.to, labels: { ...(en !== undefined && { en }), ...(ru !== undefined && { ru }) } },
    ];
  });
}

export function decodeCatalogRelations(raw: unknown): CatalogRelations {
  const relations = record(record(raw)?.relations);
  const pairs = Object.entries(record(relations?.endpoints) ?? {}).flatMap(([id, pair]) => {
    if (!Array.isArray(pair) || pair.length !== 2) return [];
    const from = endpointTypes(pair[0]);
    const to = endpointTypes(pair[1]);
    return from.length && to.length ? [{ id, from, to }] : [];
  });
  return { pairs, exact: decodeExactRelations(relations) };
}

function extractEndpoints(
  relations: CatalogRelations | undefined,
  sources: UiRelationSourceMap,
  preset: UiPresentation | undefined,
  owner: string,
  locale: "ru" | "en",
): CatalogDependencyEndpointInput[] {
  if (!relations) return [];
  const legacy = relations.pairs.map(({ id, from, to }) => {
    const missing = () => (locale === "ru" ? "Связь" : "Relation");
    const label = resolveRelationLabel(id, (source, key) => dictValue(source.locales[locale], key), {
      owner,
      sources,
      preset,
      missing,
      ...(from.length === 1 && to.length === 1 && from[0] && to[0] ? { endpoints: [from[0], to[0]] } : {}),
    });
    return { id, label, direction: "forward" as const, from, to };
  });
  return [
    ...legacy,
    ...relations.exact.flatMap(({ id, to, labels }) => {
      const label = labels[locale];
      return label === undefined ? [] : [{ id, label, direction: "forward" as const, from: [owner], to: [to] }];
    }),
  ];
}

function isEntityCollection(op: OperationDescriptor): boolean {
  return op.collection !== undefined && (op.entityType !== undefined || op.entityKind !== undefined);
}

export function descriptorsToDependencyTypes(
  descriptors: readonly OperationDescriptor[],
  config: CatalogPresetConfig,
  locale: "ru" | "en",
  schemasByOp: ReadonlyMap<string, CatalogRelations | undefined> = new Map(),
): CatalogDependencyTypeInput[] {
  const sources = relationSources(descriptors);
  const preset = readPresentation(config.presentation);
  return descriptors.filter(isEntityCollection).map((op) => {
    const prefix = op.entityType ?? op.owner;
    const locales = op.collection?.locales;
    const label =
      pickLabel(locales, locale, "menu") ?? pickLabel(locales, locale, "label") ?? op.collection?.label ?? prefix;
    const place = resolvePlacement(op, config, locale);
    return {
      prefix,
      listOp: op.name,
      label,
      ...place,
      endpoints: extractEndpoints(schemasByOp.get(op.name), sources, preset, op.owner, locale),
    };
  });
}

const MAX_SCHEMA_CACHE_SNAPSHOTS = 8;

type SchemaSnapshot = Map<string, CatalogRelations | undefined>;

function createSchemaCache() {
  const snapshots = new Map<string, SchemaSnapshot>();
  return {
    getSnapshot(key: string): SchemaSnapshot {
      let snapshot = snapshots.get(key);
      if (snapshot) return snapshot;
      if (snapshots.size >= MAX_SCHEMA_CACHE_SNAPSHOTS) {
        const oldest = snapshots.keys().next().value;
        if (oldest !== undefined) snapshots.delete(oldest);
      }
      snapshot = new Map();
      snapshots.set(key, snapshot);
      return snapshot;
    },
  };
}

async function loadSchemasByOp(
  context: Pick<OperationContext, "workspaceId" | "revision" | "signal" | "invoke">,
  readableNames: ReadonlySet<string>,
  listOps: readonly OperationDescriptor[],
  cache: ReturnType<typeof createSchemaCache>,
): Promise<Map<string, CatalogRelations | undefined>> {
  const schemasByOp = new Map<string, CatalogRelations | undefined>();
  const invoke = context.invoke;
  if (!invoke) return schemasByOp;
  const snapshot = cache.getSnapshot(`${context.workspaceId}\0${context.revision}`);
  const missing: OperationDescriptor[] = [];
  for (const op of listOps) {
    const schemaOp = op.collection?.schemaOperation;
    if (!schemaOp || !readableNames.has(schemaOp)) continue;
    if (snapshot.has(schemaOp)) {
      schemasByOp.set(op.name, snapshot.get(schemaOp));
    } else {
      missing.push(op);
    }
  }
  await Promise.all(
    missing.map(async (op) => {
      const schemaOp = op.collection?.schemaOperation;
      if (!schemaOp) return;
      try {
        const parsed = decodeCatalogRelations(await invoke(schemaOp, {}, context.signal));
        snapshot.set(schemaOp, parsed);
        schemasByOp.set(op.name, parsed);
      } catch {
        // Skip individual schema failures without breaking the full diagram.
      }
    }),
  );
  return schemasByOp;
}

function optionList(options: ReturnType<typeof record>, key: "expandedGroups" | "visiblePrefixes") {
  const value = options?.[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid catalog option: ${key}`);
  return value.map((item) => {
    if (typeof item !== "string") throw new Error(`Invalid catalog option: ${key}`);
    return item;
  });
}

function optionalScope(scope: string | undefined): Pick<CatalogDependencyOptions, "scope"> {
  return scope === undefined ? {} : { scope };
}

function readCatalogScalars(options: ReturnType<typeof record>): Pick<CatalogDependencyOptions, "scope" | "locale"> {
  const { scope, locale } = options ?? {};
  if (scope !== undefined && typeof scope !== "string") throw new Error("Invalid catalog option: scope");
  if (locale !== undefined && locale !== "en" && locale !== "ru") throw new Error("Invalid catalog option: locale");
  return { ...optionalScope(scope), ...(locale !== undefined && { locale }) };
}

function readCatalogOptions(options: ReturnType<typeof record>): CatalogDependencyOptions {
  const scalars = readCatalogScalars(options);
  const expandedGroups = optionList(options, "expandedGroups");
  const visiblePrefixes = optionList(options, "visiblePrefixes");
  return {
    ...scalars,
    ...(expandedGroups !== undefined && { expandedGroups }),
    ...(visiblePrefixes !== undefined && { visiblePrefixes }),
  };
}

export function buildCatalogDependenciesHandler(getTemplate: () => string | undefined) {
  const cache = createSchemaCache();
  return async (input: unknown, context: OperationContext) => {
    const options = record(input);
    if (input != null && !options) throw new Error("Invalid catalog options: expected object");
    const payload = readCatalogOptions(options);
    const locale = payload.locale === "en" ? "en" : "ru";
    const descriptors = context.describeWorkspaceReads?.() ?? [];
    const readableNames = new Set(descriptors.map((op) => op.name));
    const listOps = descriptors.filter(isEntityCollection);
    const schemasByOp = await loadSchemasByOp(context, readableNames, listOps, cache);
    const catalogConfig: CatalogPresetConfig = presetViews(getTemplate())?.catalog ?? {};
    return buildCatalogDependencyDiagram(
      descriptorsToDependencyTypes(descriptors, catalogConfig, locale, schemasByOp),
      payload,
    );
  };
}

export const catalogDependenciesGrants = {
  "catalog-dependencies": { read: [operationRegistry], provide: [] },
};

export function createCatalogDependenciesPlugin(getTemplate: () => string | undefined): Plugin {
  const binding = { owner: "catalog-dependencies", prefix: "catalog" };
  return {
    manifest: { id: binding.owner, version: "0.1.0", requires: [operationRegistry], provides: [] },
    setup(ctx) {
      const registry = ctx.get(operationRegistry);
      if (!registry) throw new Error("Catalog dependency services unavailable");
      const off = registry.register(
        {
          ...binding,
          operations: [
            {
              name: "catalog.dependencies",
              description: "Build server-clustered entity type dependency diagram",
              locales: { en: { title: "Catalog dependency diagram" }, ru: { title: "Схема зависимостей каталога" } },
              permission: "diagram.read",
              scope: "workspace",
              mode: "read",
              inputSchema: catalogDependenciesInput,
              handler: buildCatalogDependenciesHandler(getTemplate),
            },
          ],
        },
        binding,
      );
      ctx.effect(() => off);
    },
  };
}
