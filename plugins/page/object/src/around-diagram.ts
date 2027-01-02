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

// Archify auto-layout caps component width at 256px (248px text width, ~51 units at 8px min).
const ARCHIFY_AUTO_LABEL_MAX_CHARS = 46;
const ARCHIFY_EXPLANATION_MAX_CHARS = 1200;

function normalizeArchifyLabel(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

function truncateArchifyLabel(
  value: string,
  maxChars = ARCHIFY_AUTO_LABEL_MAX_CHARS,
): {
  readonly label: string;
  readonly explanation?: string;
} {
  const clean = normalizeArchifyLabel(value);
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return { label: clean };
  let head = chars.slice(0, Math.max(1, maxChars - 1)).join("");
  const minBreak = Math.floor(head.length * 0.7);
  const boundary = Math.max(head.lastIndexOf(" "), head.lastIndexOf("/"), head.lastIndexOf("-"), head.lastIndexOf("_"));
  if (boundary >= minBreak) head = head.slice(0, boundary);
  const trimmed = head.replace(/[\s,.;:/\\_-]+$/u, "");
  return {
    label: `${trimmed || head}…`,
    explanation: clean.slice(0, ARCHIFY_EXPLANATION_MAX_CHARS),
  };
}

interface DiagramNode {
  readonly id: string;
  readonly label: string;
  readonly key: string;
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

  const ensureNode = (key: string, label: string): string => {
    const existing = nodeMap.get(key);
    if (existing) return existing.id;
    const id = `n${String(nextNodeIndex++)}`;
    nodeMap.set(key, { id, label, key });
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
        const nodeId = ensureNode(`item:${item.id}`, label);
        pushEdge(nodeId, group.direction, item.relationLabel ?? group.relationLabel);
      }
      continue;
    }
    const nodeId = ensureNode(`group:${String(groupIndex)}`, groupLabel(group, numberFmt));
    pushEdge(nodeId, group.direction, group.relationLabel);
  }

  return { nodes: [...nodeMap.values()], edges };
}

export function buildAroundMermaid(
  title: string,
  groups: readonly AroundDiagramGroup[],
  direction: "LR" | "TD" = "LR",
): string {
  const graph = buildDiagramGraph(groups);
  const lines = [`graph ${direction}`, `  center["${escapeMermaid(title)}"]`];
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

export function buildAroundArchify(title: string, diagramTitle: string, groups: readonly AroundDiagramGroup[]): string {
  const graph = buildDiagramGraph(groups);
  const toComponent = (id: string, type: "cloud" | "backend", rawLabel: string) => {
    const { label, explanation } = truncateArchifyLabel(rawLabel);
    return { id, type, label, ...(explanation ? { explanation } : {}) };
  };
  const components = [
    toComponent("center", "cloud", title),
    ...graph.nodes.map(({ id, label }) => toComponent(id, "backend", label)),
  ];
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
      layout: { mode: "auto" },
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

export function aroundDiagramTargets(groups: readonly AroundDiagramGroup[]): ReadonlyMap<string, string> {
  return new Map(buildDiagramGraph(groups).nodes.map(({ id, key }) => [id, key]));
}

export function buildAroundDiagramEngines(
  title: string,
  diagramTitle: string,
  groups: readonly AroundDiagramGroup[],
  mermaidDirection: "LR" | "TD" = "LR",
): readonly AroundDiagramEngine[] {
  return [
    { id: "likec4", label: "LikeC4", format: "likec4", source: buildAroundLikeC4(title, groups) },
    { id: "mermaid", label: "Mermaid", format: "mermaid", source: buildAroundMermaid(title, groups, mermaidDirection) },
    { id: "archify", label: "Archify", format: "archify", source: buildAroundArchify(title, diagramTitle, groups) },
  ];
}
