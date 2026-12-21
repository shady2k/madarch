import type { GraphEdgeData, GraphNodeData } from "@madarch/contract-renderer";
import { mermaidText, safeHref } from "./text.ts";
import { uniqueSafeIds } from "./safe-ids.ts";

const SHAPES: Readonly<Record<string, readonly [string, string]>> = {
  person: ["([", "])"],
  store: ["[(", ")]"],
  broker: ["[[", "]]"],
};
const BOX: readonly [string, string] = ["[", "]"];
const STRAIGHT = '%%{init: {"flowchart": {"curve": "linear"}}}%%';
const RESERVED = new Set(
  "accdescr acctitle call callback class classdef click default direction end flowchart graph href interpolate linkstyle style subgraph".split(
    " ",
  ),
);

function nodeIds(nodes: readonly GraphNodeData[]): Map<string, string> {
  return uniqueSafeIds(
    nodes.map((node) => node.id),
    (id) => {
      const replaced = id.replace(/[^A-Za-z0-9_]/g, "_") || "n";
      return RESERVED.has(replaced.toLowerCase()) ? `${replaced}_` : replaced;
    },
  );
}

function formatNode(node: GraphNodeData, id: string): string {
  const [open, close] = SHAPES[node.kind] ?? BOX;
  const label = node.label === "" ? node.id : node.label;
  return `${id}${open}"${mermaidText(label)}"${close}`;
}

export function flowEdgeId(edge: GraphEdgeData, index: number): string | undefined {
  if (edge.id || edge.href !== undefined || edge.title !== undefined) return `ma_edge_${String(index + 1)}`;
  return undefined;
}

function formatEdge(edge: GraphEdgeData, ids: ReadonlyMap<string, string>, edgeId?: string): string | undefined {
  const from = ids.get(edge.from);
  const to = ids.get(edge.to);
  if (!from || !to) return undefined;
  const arrow = edge.both ? "<-->" : edge.dashed ? "-.->" : "-->";
  const link = edgeId ? `${edgeId}@${arrow}` : arrow;
  return edge.label ? `  ${from} ${link}|"${mermaidText(edge.label)}"| ${to}` : `  ${from} ${link} ${to}`;
}

function appendClicks(nodes: readonly GraphNodeData[], ids: ReadonlyMap<string, string>, lines: string[]): void {
  for (const node of nodes) {
    const id = ids.get(node.id);
    const href = safeHref(node.href);
    if (id && href) lines.push(`  click ${id} href "${mermaidText(href)}" "${mermaidText(node.title ?? node.label)}"`);
  }
}

export function flowchartMermaid(nodes: readonly GraphNodeData[], edges: readonly GraphEdgeData[]): string {
  const ids = nodeIds(nodes);
  const lines: string[] = [STRAIGHT, "flowchart LR"];
  for (const node of nodes) {
    const id = ids.get(node.id);
    if (id) lines.push(`  ${formatNode(node, id)}`);
  }
  for (const [index, edge] of edges.entries()) {
    const line = formatEdge(edge, ids, flowEdgeId(edge, index));
    if (line) lines.push(line);
  }
  appendClicks(nodes, ids, lines);
  return `${lines.join("\n")}\n`;
}
