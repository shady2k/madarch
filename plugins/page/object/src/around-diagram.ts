import { localization } from "@madarch/contract-i18n";
import type { UiDiagramFrameProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type AroundDiagramEngine = NonNullable<UiDiagramFrameProps["engines"]>[number];

export interface AroundDiagramItem {
  readonly id: string;
  readonly label: string;
  readonly relationLabel?: string;
}

export interface AroundDiagramGroup {
  readonly direction: "out" | "in";
  readonly label: string;
  readonly count: number;
  readonly relationLabel?: string;
  readonly items?: readonly AroundDiagramItem[];
}

export const AROUND_GROUP_COLLAPSE_THRESHOLD = 10;

const NODE_WIDTH = 260;
const NODE_HEIGHT = 64;
const COL_STEP = 380;
const ROW_STEP = 110;

interface DiagramNode {
  readonly id: string;
  readonly label: string;
  readonly side: "in" | "out";
}

interface DiagramEdge {
  readonly id: string;
  readonly nodeId: string;
  readonly direction: "in" | "out";
  readonly label?: string;
}

interface DiagramGraph {
  readonly nodes: readonly DiagramNode[];
  readonly edges: readonly DiagramEdge[];
}

function escapeMermaid(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', "\x27")
    .replaceAll("|", "/")
    .replaceAll(/[\r\n]+/g, " ")
    .trim();
}

function groupLabel(group: AroundDiagramGroup, numberFmt: Intl.NumberFormat): string {
  return `${group.label} · ${numberFmt.format(group.count)}`;
}

function shouldExpandGroup(group: AroundDiagramGroup): boolean {
  if (!group.items || group.items.length === 0) return false;
  return group.items.length <= AROUND_GROUP_COLLAPSE_THRESHOLD && group.count <= AROUND_GROUP_COLLAPSE_THRESHOLD;
}

function buildDiagramGraph(groups: readonly AroundDiagramGroup[]): DiagramGraph {
  const numberFmt = new Intl.NumberFormat();
  const nodeMap = new Map<string, DiagramNode>();
  const edgeKeys = new Set<string>();
  const edges: DiagramEdge[] = [];
  let nextNodeIndex = 0;

  const ensureNode = (key: string, label: string, side: "in" | "out"): string => {
    const existing = nodeMap.get(key);
    if (existing) return existing.id;
    const id = `n${String(nextNodeIndex++)}`;
    nodeMap.set(key, { id, label, side });
    return id;
  };

  const pushEdge = (nodeId: string, direction: "in" | "out", rawLabel?: string): void => {
    const label = rawLabel?.trim() || undefined;
    const dedupeKey = `${direction}:${nodeId}:${label ?? ""}`;
    if (edgeKeys.has(dedupeKey)) return;
    edgeKeys.add(dedupeKey);
    edges.push({ id: `e${String(edges.length)}`, nodeId, direction, ...(label ? { label } : {}) });
  };

  for (const [groupIndex, group] of groups.entries()) {
    if (shouldExpandGroup(group)) {
      for (const item of group.items ?? []) {
        const label = item.label.trim() || item.id;
        const nodeId = ensureNode(`item:${item.id}`, label, group.direction);
        pushEdge(nodeId, group.direction, item.relationLabel ?? group.relationLabel);
      }
      continue;
    }
    const nodeId = ensureNode(`group:${String(groupIndex)}`, groupLabel(group, numberFmt), group.direction);
    pushEdge(nodeId, group.direction, group.relationLabel);
  }

  return { nodes: [...nodeMap.values()], edges };
}

export function buildAroundMermaid(title: string, groups: readonly AroundDiagramGroup[]): string {
  const graph = buildDiagramGraph(groups);
  const lines = ["graph LR", `  center["${escapeMermaid(title)}"]`];
  for (const node of graph.nodes) {
    lines.push(`  ${node.id}["${escapeMermaid(node.label)}"]`);
  }
  for (const edge of graph.edges) {
    const label = edge.label ? escapeMermaid(edge.label) : "";
    if (edge.direction === "out") {
      lines.push(label ? `  center -->|"${label}"| ${edge.nodeId}` : `  center --> ${edge.nodeId}`);
    } else {
      lines.push(label ? `  ${edge.nodeId} -->|"${label}"| center` : `  ${edge.nodeId} --> center`);
    }
  }
  return lines.join("\n");
}

export function buildAroundLikeC4(title: string, groups: readonly AroundDiagramGroup[]): string {
  const graph = buildDiagramGraph(groups);
  const modelLines = [
    `  center = entity ${JSON.stringify(title)}`,
    ...graph.nodes.map((node) => `  ${node.id} = entity ${JSON.stringify(node.label)}`),
    ...graph.edges.map((edge) => {
      const arrow = edge.direction === "out" ? `center -> ${edge.nodeId}` : `${edge.nodeId} -> center`;
      return edge.label ? `  ${arrow} ${JSON.stringify(edge.label)}` : `  ${arrow}`;
    }),
  ];
  return [
    "specification {",
    "  element entity",
    "}",
    "",
    "model {",
    ...modelLines,
    "}",
    "",
    "views {",
    "  view index {",
    `    title ${JSON.stringify(title)}`,
    "    include *",
    "  }",
    "}",
  ].join("\n");
}

function columnY(row: number, columnSize: number, maxRows: number): number {
  const offset = ((maxRows - columnSize) * ROW_STEP) / 2;
  return Math.round(offset + row * ROW_STEP);
}

function archifyNode(id: string, type: string, label: string, x: number, y: number): Record<string, unknown> {
  return { id, type, label, pos: [x, y], size: [NODE_WIDTH, NODE_HEIGHT] };
}

function buildArchifyComponents(title: string, graph: DiagramGraph): Record<string, unknown>[] {
  const incoming = graph.nodes.filter((node) => node.side === "in");
  const outgoing = graph.nodes.filter((node) => node.side === "out");
  const maxRows = Math.max(1, incoming.length, outgoing.length);
  const centerX = incoming.length > 0 ? COL_STEP : 0;
  const outgoingX = centerX + COL_STEP;
  return [
    archifyNode("center", "cloud", title, centerX, columnY(0, 1, maxRows)),
    ...incoming.map((node, row) =>
      archifyNode(node.id, "backend", node.label, 0, columnY(row, incoming.length, maxRows)),
    ),
    ...outgoing.map((node, row) =>
      archifyNode(node.id, "backend", node.label, outgoingX, columnY(row, outgoing.length, maxRows)),
    ),
  ];
}

export function buildAroundArchify(title: string, diagramTitle: string, groups: readonly AroundDiagramGroup[]): string {
  const graph = buildDiagramGraph(groups);
  const components = buildArchifyComponents(title, graph);
  const connections = graph.edges.map((edge) => ({
    id: edge.id,
    from: edge.direction === "out" ? "center" : edge.nodeId,
    to: edge.direction === "out" ? edge.nodeId : "center",
    route: "auto",
    ...(edge.label ? { label: edge.label } : {}),
  }));
  const locale = localization()?.language().startsWith("ru") ? "ru" : "en";
  return JSON.stringify(
    {
      schema_version: 1,
      diagram_type: "architecture",
      meta: {
        title: diagramTitle,
        subtitle: t("around-diagram-subtitle", {
          nodes: String(components.length),
          edges: String(connections.length),
        }),
        locale,
        output: "diagram.html",
      },
      components,
      connections,
    },
    null,
    2,
  );
}

export function buildAroundDiagramEngines(
  title: string,
  diagramTitle: string,
  groups: readonly AroundDiagramGroup[],
): readonly AroundDiagramEngine[] {
  return [
    { id: "likec4", label: "LikeC4", format: "likec4", source: buildAroundLikeC4(title, groups) },
    { id: "mermaid", label: "Mermaid", format: "mermaid", source: buildAroundMermaid(title, groups) },
    { id: "archify", label: "Archify", format: "archify", source: buildAroundArchify(title, diagramTitle, groups) },
  ];
}
