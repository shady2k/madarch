import type { GraphEdgeData, GraphNodeData, RenderDiagnostic } from "@madarch/contract-renderer";
import { byCodePoint, uniqueSafeIds } from "./safe-ids.ts";

const STYLES: Readonly<Record<string, readonly string[]>> = {
  person: ["shape person"],
  store: ["shape storage"],
  broker: ["shape queue"],
  external: ["color muted", "border dashed"],
};
const RESERVED = new Set([
  "BottomTop",
  "LeftRight",
  "RightLeft",
  "TopBottom",
  "and",
  "autoLayout",
  "border",
  "color",
  "deploymentNode",
  "description",
  "dynamic",
  "exclude",
  "extend",
  "extends",
  "from",
  "global",
  "head",
  "icon",
  "import",
  "include",
  "index",
  "instanceOf",
  "is",
  "it",
  "kind",
  "likec4lib",
  "line",
  "link",
  "metadata",
  "multiple",
  "navigateTo",
  "not",
  "notation",
  "notes",
  "of",
  "opacity",
  "or",
  "order",
  "padding",
  "predicate",
  "rank",
  "rgb",
  "rgba",
  "shape",
  "size",
  "specification",
  "style",
  "summary",
  "tag",
  "tail",
  "technology",
  "this",
  "title",
  "variant",
  "views",
  "where",
  "with",
]);
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\b": "\\b",
  "\f": "\\f",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\v": "\\v",
  "\u0000": "\\0",
};

function likec4Text(value: string): string {
  let out = "";
  for (const char of value) out += ESCAPES[char] ?? char;
  return `"${out}"`;
}

function identifier(id: string): string {
  const replaced = id.replace(/[^A-Za-z0-9_-]/g, "_");
  const started = /^[A-Za-z]/.test(replaced) ? replaced : `_${replaced}`;
  return RESERVED.has(started) ? `${started}_` : started;
}

function kindLines(kind: string): string[] {
  const safeKind = identifier(kind);
  const style = STYLES[kind];
  if (!style) return [`  element ${safeKind}`];
  return [`  element ${safeKind} {`, "    style {", ...style.map((line) => `      ${line}`), "    }", "  }"];
}

function isAncestor(parents: ReadonlyMap<string, string | undefined>, ancestor: string, id: string): boolean {
  for (let up = parents.get(id); up !== undefined; up = parents.get(up)) {
    if (up === ancestor) return true;
  }
  return false;
}

function relationLine(edge: GraphEdgeData, fqns: ReadonlyMap<string, string>): string[] {
  const from = fqns.get(edge.from);
  const to = fqns.get(edge.to);
  if (!from || !to) return [];
  const label = edge.both ? `${edge.label} ⇄` : edge.label;
  const line = `  ${from} -> ${to} ${likec4Text(label)}`;
  return edge.dashed ? [`${line} {`, "    style {", "      line dashed", "    }", "  }"] : [line];
}

function emitModel(
  nodes: readonly GraphNodeData[],
  names: ReadonlyMap<string, string>,
  lines: string[],
  fqns: Map<string, string>,
): void {
  for (const node of [...nodes].sort((a, b) => byCodePoint(a.id, b.id))) {
    const id = names.get(node.id) ?? identifier(node.id);
    fqns.set(node.id, id);
    const label = node.label === "" ? node.id : node.label;
    const head = `  ${id} = ${identifier(node.kind)} ${likec4Text(label)}`;
    if (node.technology) {
      lines.push(`${head} {`, `    technology ${likec4Text(node.technology)}`, "  }");
    } else {
      lines.push(head);
    }
  }
}

export function buildLikeC4Workspace(
  nodes: readonly GraphNodeData[],
  edges: readonly GraphEdgeData[],
  title = "Diagram",
): { readonly workspace: string; readonly diagnostics: readonly RenderDiagnostic[] } {
  const names = uniqueSafeIds(
    nodes.map((node) => node.id),
    identifier,
  );
  const parents = new Map(nodes.map((node) => [node.id, node.parent]));
  const kinds = [...new Set(nodes.map((node) => node.kind))].sort(byCodePoint);
  const lines: string[] = ["specification {"];
  for (const kind of kinds) lines.push(...kindLines(kind));
  lines.push("}", "", "model {");
  const fqns = new Map<string, string>();
  emitModel(nodes, names, lines, fqns);
  const diagnostics: RenderDiagnostic[] = [];
  for (const edge of edges) {
    const bad =
      edge.from === edge.to || isAncestor(parents, edge.from, edge.to) || isAncestor(parents, edge.to, edge.from);
    if (bad) {
      diagnostics.push({
        severity: "warning",
        code: "LIKEC4_RELATION_SKIPPED",
        message: `Relation ${edge.from} -> ${edge.to} cannot be drawn in LikeC4`,
      });
      continue;
    }
    lines.push(...relationLine(edge, fqns));
  }
  lines.push("}", "", "views {", "  view index {", `    title ${likec4Text(title)}`, "    include *", "  }", "}", "");
  return { workspace: lines.join("\n"), diagnostics };
}
