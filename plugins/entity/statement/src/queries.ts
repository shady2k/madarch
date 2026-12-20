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
  ascending(String(a["name"]), String(b["name"]));

function sectionFilter(i: Data) {
  const page = i["page"] === undefined ? undefined : string(i["page"]);
  const section = i["section"] === undefined ? undefined : string(i["section"]);
  const language = i["language"] === undefined ? undefined : string(i["language"]);
  const stale = i["includeStale"];
  if (stale !== undefined && typeof stale !== "boolean") throw new Error("Expected includeStale boolean");
  return (n: Node) =>
    (page === undefined || n["page"] === page) &&
    (section === undefined || n["section"] === section) &&
    (language === undefined || n["language"] === language) &&
    (stale !== false || n["freshness"] !== "stale");
}
export async function get(a: Access, i: Data) {
  const id = string(i["id"]);
  const node = (await sourceNodes(a, [id])).get(id);
  if (!stmt(node)) return null;
  return (await details(a, [{ node, edges: await edgesAt(a, id) }]))[0];
}
export async function page(a: Access, i: Data, orphans = false) {
  if (!orphans) string(i["page"]);
  const filter = sectionFilter(i);
  const { nodes } = await snapshot(a, { nodeType: "statement" });
  const rows = [];
  for (const node of [...nodes.values()].filter(filter).sort(ordered)) {
    const edges = await edgesAt(a, node.id);
    if (!orphans || !grounds(edges).some((edge) => edge.fromId === node.id)) rows.push({ node, edges });
  }
  return { items: await details(a, rows) };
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
  const detail = [];
  for (const { node } of rows) detail.push({ node, edges: await edgesAt(a, node.id) });
  detail.sort((x, y) => ordered(x.node, y.node));
  return { items: await details(a, detail) };
}
