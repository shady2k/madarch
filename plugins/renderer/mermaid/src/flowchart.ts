import type { GraphEdgeData, GraphNodeData } from "@madarch/contract-renderer";
import { uniqueSafeIds } from "./safe-ids.ts";

const SHAPES: Readonly<Record<string, readonly [string, string]>> = {
  person: ["([", "])"],
  store: ["[(", ")]"],
  broker: ["[[", "]]"],
};
const BOX: readonly [string, string] = ["[", "]"];
const STRAIGHT = '%%{init: {"flowchart": {"curve": "linear"}}}%%';
const RESERVED = new Set([
  "accdescr",
  "acctitle",
  "call",
  "callback",
  "class",
  "classdef",
  "click",
  "default",
  "direction",
  "end",
  "flowchart",
  "graph",
  "href",
  "interpolate",
  "linkstyle",
  "style",
  "subgraph",
]);
const MERMAID_ENTITIES: Readonly<Record<string, string>> = {
  '"': "#quot;",
  "&": "#amp;",
  "<": "#lt;",
  ">": "#gt;",
};

function escapeMermaidChar(char: string): string {
  const named = MERMAID_ENTITIES[char];
  if (named) return named;
  const code = char.codePointAt(0) ?? 0;
  if (code <= 0x1f || code === 0x7f || "#|`".includes(char)) return `#${String(code)};`;
  return char;
}

function mermaidText(text: string): string {
  let out = "";
  for (const char of text) out += escapeMermaidChar(char);
  return out;
}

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

function formatEdge(edge: GraphEdgeData, ids: ReadonlyMap<string, string>): string | undefined {
  const from = ids.get(edge.from);
  const to = ids.get(edge.to);
  if (!from || !to) return undefined;
  const arrow = edge.both ? "<-->" : edge.dashed ? "-.->" : "-->";
  return edge.label ? `  ${from} ${arrow}|"${mermaidText(edge.label)}"| ${to}` : `  ${from} ${arrow} ${to}`;
}

function appendClicks(nodes: readonly GraphNodeData[], ids: ReadonlyMap<string, string>, lines: string[]): void {
  for (const node of nodes) {
    const id = ids.get(node.id);
    if (id && node.href) lines.push(`  click ${id} href "${node.href}" "${mermaidText(node.title ?? node.label)}"`);
  }
}

export function flowchartMermaid(nodes: readonly GraphNodeData[], edges: readonly GraphEdgeData[]): string {
  const ids = nodeIds(nodes);
  const lines: string[] = [STRAIGHT, "flowchart LR"];
  for (const node of nodes) {
    const id = ids.get(node.id);
    if (id) lines.push(`  ${formatNode(node, id)}`);
  }
  for (const edge of edges) {
    const line = formatEdge(edge, ids);
    if (line) lines.push(line);
  }
  appendClicks(nodes, ids, lines);
  return `${lines.join("\n")}\n`;
}
