import type { Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
import { readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";

import { schema } from "./schema.ts";

export type Data = Readonly<Record<string, unknown>>;
export const object = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
export const record = (v: unknown): Data => {
  if (!object(v)) throw new Error("Expected object");
  return v;
};
export const string = (v: unknown): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error("Expected non-empty string");
  return v;
};
export type Access = { graph: Graph; scope: Scope; signal: AbortSignal; context: OperationContext; now: () => string };
export const snapshot = (a: Access, q: Query) => readSnapshot(a.graph, a.scope, a.signal, 1, { limit: 40_000, ...q });
export const restricted = Object.freeze({ redacted: true, status: "restricted" });
const getNames = (nodes: readonly Node[]) => [...new Set(nodes.map((n) => `${n.entityType}.get`))];
export const visibleTypes = (a: Access, nodes: readonly Node[]) =>
  new Set((a.context.describeWorkspaceReads?.(getNames(nodes)) ?? []).map((d) => d.name));
export const canRead = (allowed: ReadonlySet<string>, n?: Node) => Boolean(n && allowed.has(`${n.entityType}.get`));
export const sourceNodes = async (a: Access, ids: readonly string[]) => {
  const nodes = new Map<string, Node>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const batch = await snapshot(a, { ids: unique.slice(i, i + 200).map((id) => `node:${id}`) });
    for (const [id, n] of batch.nodes) nodes.set(id, n);
  }
  return nodes;
};
const other = (e: Edge, id: string) => (e.fromId === id ? e.toId : e.fromId);
const active = (edges: Iterable<Edge>) => [...edges].filter((e) => e.active);
export const grounds = (edges: Iterable<Edge>) => active(edges).filter((e) => e.relationType === "grounded-in");
export const edgesAt = async (a: Access, id: string) =>
  active((await snapshot(a, { edgeEndpointId: id })).edges.values());

export function publicNode(n: Node) {
  // Provenance is presented only on authorized edges, not copied from raw node metadata.
  const keys = [
    "id",
    "entityType",
    "title",
    "version",
    "createdAt",
    "updatedAt",
    "updatedBy",
    ...Object.keys(statementFields),
  ];
  return Object.fromEntries(keys.filter((k) => Object.hasOwn(n, k)).map((k) => [k, n[k]]));
}
const statementFields = schema.fields;

export async function details(a: Access, rows: readonly { node: Node; edges: readonly Edge[] }[]) {
  const nodes = await sourceNodes(
    a,
    rows.flatMap(({ node, edges }) => edges.map((e) => other(e, node.id))),
  );
  const allowed = visibleTypes(a, [...nodes.values()]);
  const safe = (e: Edge, id: string) => (canRead(allowed, nodes.get(other(e, id))) ? e : restricted);
  return rows.map(({ node, edges }) => ({
    entity: publicNode(node),
    outgoing: edges.filter((e) => e.fromId === node.id).map((e) => safe(e, node.id)),
    incoming: edges.filter((e) => e.toId === node.id).map((e) => safe(e, node.id)),
  }));
}
