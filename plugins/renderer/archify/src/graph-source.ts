import type { ServiceToken } from "@madarch/plugin-api";
import type { Operations } from "@madarch/contract-operations";
import type { GraphDiagramQuery, GraphEdgeData, GraphNodeData } from "@madarch/contract-renderer";

export interface GraphScope {
  readonly graphId: string;
  readonly subject: string;
  readonly revision: string;
}

export interface GraphPage {
  readonly items: readonly unknown[];
  readonly cursor?: string;
}

export interface GraphReader {
  read(
    scope: GraphScope,
    query: { readonly cursor?: string; readonly limit?: number },
    signal: AbortSignal,
  ): Promise<GraphPage>;
}

export const graphReaderToken: ServiceToken<GraphReader> = { name: "graph.v1" };

interface GraphSnapshot {
  readonly nodes: readonly GraphNodeData[];
  readonly edges: readonly GraphEdgeData[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseNode(item: Record<string, unknown>): GraphNodeData | undefined {
  const id = asString(item["id"]) ?? asString(item["uid"]);
  if (!id) return undefined;
  const kind = asString(item["kind"]) ?? "entity";
  const label = asString(item["label"]) ?? asString(item["name"]) ?? id;
  const title = asString(item["title"]);
  return { id, kind, label, ...(title ? { title } : {}) };
}

function parseEdge(item: Record<string, unknown>): GraphEdgeData | undefined {
  const from = asString(item["from"]) ?? asString(item["source"]);
  const to = asString(item["to"]) ?? asString(item["target"]);
  if (!from || !to) return undefined;
  const label = asString(item["label"]) ?? asString(item["relation"]) ?? "";
  return { from, to, label };
}

function collectFromItems(items: readonly unknown[]): GraphSnapshot {
  const nodes: GraphNodeData[] = [];
  const edges: GraphEdgeData[] = [];
  for (const raw of items) {
    const rec = asRecord(raw);
    if (!rec) continue;
    const edge = parseEdge(rec);
    if (edge) {
      edges.push(edge);
      continue;
    }
    const node = parseNode(rec);
    if (node) nodes.push(node);
  }
  return { nodes, edges };
}

function parseOperationPayload(raw: unknown): GraphSnapshot {
  const rec = asRecord(raw);
  if (!rec) return { nodes: [], edges: [] };
  if (Array.isArray(rec["items"])) return collectFromItems(rec["items"] as readonly unknown[]);
  const rawNodes = Array.isArray(rec["nodes"]) ? (rec["nodes"] as readonly unknown[]) : [];
  const rawEdges = Array.isArray(rec["edges"]) ? (rec["edges"] as readonly unknown[]) : [];
  const nodes = rawNodes.flatMap((item) => {
    const r = asRecord(item);
    const parsed = r ? parseNode(r) : undefined;
    return parsed ? [parsed] : [];
  });
  const edges = rawEdges.flatMap((item) => {
    const r = asRecord(item);
    const parsed = r ? parseEdge(r) : undefined;
    return parsed ? [parsed] : [];
  });
  return { nodes, edges };
}

function buildReadQuery(query: GraphDiagramQuery): { readonly cursor?: string; readonly limit?: number } {
  return {
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
  };
}

function buildOpInput(query: GraphDiagramQuery): Record<string, unknown> {
  return {
    graphId: query.graphId,
    ...(query.entityId !== undefined ? { entityId: query.entityId } : {}),
    ...(query.depth !== undefined ? { depth: query.depth } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
  };
}

export async function readGraphSnapshot(
  query: GraphDiagramQuery,
  sources: { readonly graph?: GraphReader | undefined; readonly operations?: Operations | undefined },
  signal: AbortSignal,
): Promise<GraphSnapshot> {
  if (sources.graph) {
    const scope = { graphId: query.graphId, subject: query.subject, revision: query.revision };
    const page = await sources.graph.read(scope, buildReadQuery(query), signal);
    return collectFromItems(page.items);
  }
  if (sources.operations) {
    const payload = await sources.operations.invoke(query.operationName ?? "graph.read", buildOpInput(query), signal);
    return parseOperationPayload(payload);
  }
  throw new Error("Neither graph.v1 nor operations.v1 is available to read graph data");
}
