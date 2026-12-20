import type { Edge, Node } from "@madarch/entity-runtime";
import {
  canRead,
  details,
  edgesAt,
  grounds,
  restricted,
  snapshot,
  sourceNodes,
  string,
  visibleTypes,
} from "./sources.ts";
import type { Access, Data } from "./sources.ts";

const stmt = (n: Node | undefined): n is Node => n?.entityType === "statement";
const ascending = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const section = (n: Node) => (typeof n["section"] === "string" ? n["section"] : "");
const ordered = (a: Node, b: Node) =>
  ascending(section(a), section(b)) ||
  Number(a["order"]) - Number(b["order"]) ||
  ascending(String(a["name"]), String(b["name"])) ||
  ascending(String(a["page"]), String(b["page"]));

function pageFilters(i: Data) {
  const nodeFields = ["page", "section", "language"].flatMap((field) =>
    i[field] === undefined ? [] : [{ field, value: string(i[field]) }],
  );
  const stale = i["includeStale"];
  if (stale !== undefined && typeof stale !== "boolean") throw new Error("Expected includeStale boolean");
  // The graph index trims strings; preserve the exact-match semantics of statement queries.
  const matches = (n: Node) =>
    nodeFields.every(({ field, value }) => n[field] === value) && (stale !== false || n["freshness"] !== "stale");
  return { nodeFields, matches };
}
async function loadEdges(a: Access, nodes: readonly Node[]) {
  const rows = [];
  for (let i = 0; i < nodes.length; i += 16) {
    rows.push(
      ...(await Promise.all(nodes.slice(i, i + 16).map(async (node) => ({ node, edges: await edgesAt(a, node.id) })))),
    );
  }
  return rows;
}
export async function get(a: Access, i: Data) {
  const id = string(i["id"]);
  const node = (await sourceNodes(a, [id])).get(id);
  if (!stmt(node)) return null;
  return (await details(a, [{ node, edges: await edgesAt(a, id) }]))[0];
}
export async function page(a: Access, i: Data, orphans = false) {
  if (!orphans) string(i["page"]);
  const { nodeFields, matches } = pageFilters(i);
  const { nodes } = await snapshot(a, { nodeType: "statement", nodeFields });
  const rows = await loadEdges(a, [...nodes.values()].filter(matches).sort(ordered));
  return {
    items: await details(
      a,
      orphans ? rows.filter(({ node, edges }) => !grounds(edges).some((edge) => edge.fromId === node.id)) : rows,
    ),
  };
}
export async function dependentRows(a: Access, source: string, edges: readonly Edge[]) {
  const links = grounds(edges).filter((e) => e.toId === source);
  const nodes = await sourceNodes(
    a,
    links.map((e) => e.fromId),
  );
  return links.flatMap((edge) => {
    const node = nodes.get(edge.fromId);
    return stmt(node) ? [{ node, edge }] : [];
  });
}
export async function dependents(a: Access, i: Data) {
  const id = string(i["sourceId"]);
  const nodes = await sourceNodes(a, [id]);
  if (!canRead(visibleTypes(a, [...nodes.values()]), nodes.get(id))) return { items: [], source: restricted };
  const rows = await dependentRows(a, id, await edgesAt(a, id));
  const nodesInOrder = rows.map(({ node }) => node).sort(ordered);
  return { items: await details(a, await loadEdges(a, nodesInOrder)) };
}
