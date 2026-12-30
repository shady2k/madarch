import type { UiDependencyNode } from "@madarch/contract-ui";

export interface PlanDiagramLabels {
  readonly status: Readonly<Record<UiDependencyNode["status"], string>>;
  readonly reason: Readonly<Record<UiDependencyNode["reason"], string>>;
}

const DIAGRAM_HEADER = [
  '%%{init: {"flowchart": {"curve": "basis", "nodeSpacing": 28, "rankSpacing": 56}}}%%',
  "flowchart LR",
  "  classDef planDone stroke:#4fd19b,stroke-width:1.5px",
  "  classDef planRunning stroke:#b59cff,stroke-width:2px",
  "  classDef planGap stroke:#e8ba6b,stroke-width:1.5px,stroke-dasharray:6 4",
  "  classDef planFailed stroke:#f28482,stroke-width:2px",
  "  classDef planSkipped stroke:#6b655d,stroke-width:1px,stroke-dasharray:4 4",
  "  classDef planPending stroke:#77736b,stroke-width:1px",
] as const;

const EDGE_STYLE: Readonly<Record<"done" | "active" | "failed", string>> = {
  done: "stroke:#4fd19b,stroke-width:1.5px",
  active: "stroke:#b59cff,stroke-width:1.5px",
  failed: "stroke:#f28482,stroke-width:1.5px",
};

function escapeLabel(value: string): string {
  return value
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .replaceAll('"', "'")
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .replaceAll("#", "№")
    .replaceAll(";", ",")
    .trim();
}

function truncate(value: string, max = 56): string {
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
}

function nodeLabel(node: UiDependencyNode, labels: PlanDiagramLabels): string {
  const status = escapeLabel(labels.status[node.status]);
  const reason = escapeLabel(labels.reason[node.reason]);
  const title = escapeLabel(truncate(node.title, 42));
  const detail = [node.error, node.skipReason, node.summary].find((item): item is string => Boolean(item?.trim()));
  const lines = [`${status} · ${reason}`, title];
  if (detail) lines.push(escapeLabel(truncate(detail, 52)));
  return lines.join("\n");
}

function nodeClassName(node: UiDependencyNode): string {
  if (node.reason === "gap" && node.status !== "failed") return "planGap";
  if (node.status === "done") return "planDone";
  if (node.status === "running") return "planRunning";
  if (node.status === "failed") return "planFailed";
  return node.status === "skipped" ? "planSkipped" : "planPending";
}

function edgeKind(source: UiDependencyNode | undefined, target: UiDependencyNode): "done" | "active" | "failed" | null {
  if (target.status === "failed") return "failed";
  if (target.status === "running" || target.status === "waiting") return "active";
  return source?.status === "done" ? "done" : null;
}

function appendNodeEdges(
  node: UiDependencyNode,
  byId: ReadonlyMap<string, UiDependencyNode>,
  idMap: ReadonlyMap<string, string>,
  out: { readonly edges: string[]; readonly styles: string[] },
): void {
  const to = idMap.get(node.id);
  if (!to) return;
  for (const depId of node.dependsOn) {
    const from = idMap.get(depId);
    if (!from || from === to) continue;
    const kind = edgeKind(byId.get(depId), node);
    out.edges.push(`  ${from} ${kind === "active" || kind === "failed" ? "-.->" : "-->"} ${to}`);
    if (kind) out.styles.push(`  linkStyle ${String(out.edges.length - 1)} ${EDGE_STYLE[kind]}`);
  }
}

function buildEdgeLines(
  nodes: readonly UiDependencyNode[],
  idMap: ReadonlyMap<string, string>,
): { readonly edges: string[]; readonly styles: string[] } {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const out = { edges: [] as string[], styles: [] as string[] };
  for (const node of nodes) appendNodeEdges(node, byId, idMap, out);
  return out;
}

export const planDiagramNodeId = (index: number): string => `n${String(index)}`;

export function buildPlanMermaid(nodes: readonly UiDependencyNode[], labels: PlanDiagramLabels): string {
  if (!nodes.length) return "";
  const idMap = new Map(nodes.map((node, index) => [node.id, planDiagramNodeId(index)]));
  const nodeLines = nodes.map(
    (node) => `  ${idMap.get(node.id) ?? "n0"}["${nodeLabel(node, labels)}"]:::${nodeClassName(node)}`,
  );
  const { edges, styles } = buildEdgeLines(nodes, idMap);
  return [...DIAGRAM_HEADER, ...nodeLines, ...edges, ...styles].join("\n");
}
