import type { Change, Graph, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";

export type RecordData = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is RecordData {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface Node extends RecordData {
  readonly id: string;
  readonly entityType: string;
}

export interface Edge extends RecordData {
  readonly id: string;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly active: boolean;
}

export interface Snapshot {
  readonly nodeIds: Set<string>;
  readonly nodes: Map<string, Node>;
  readonly edges: Map<string, Edge>;
}

export interface Runtime {
  readonly graph: Graph;
  readonly signal: AbortSignal;
  readonly scope: (context: OperationContext) => Scope;
  readonly now: () => string;
}

function isNode(row: RecordData): row is Node {
  return typeof row["id"] === "string" && typeof row["entityType"] === "string";
}

function isEdge(row: RecordData): row is Edge {
  return (
    typeof row["id"] === "string" &&
    typeof row["relationType"] === "string" &&
    typeof row["fromId"] === "string" &&
    typeof row["toId"] === "string" &&
    typeof row["active"] === "boolean"
  );
}

function setLatest<T extends Node | Edge>(items: Map<string, T>, value: T): void {
  const previous = items.get(value.id);
  if (Number(value["version"] ?? 0) >= Number(previous?.["version"] ?? 0)) items.set(value.id, value);
}

function fold(snapshot: Snapshot, row: unknown): void {
  if (!isRecord(row) || !isRecord(row["value"])) return;
  const value = row["value"];
  if (row["kind"] === "node") {
    if (typeof value["id"] === "string") snapshot.nodeIds.add(value["id"]);
    if (isNode(value)) setLatest(snapshot.nodes, value);
  }
  if (row["kind"] === "edge" && isEdge(value)) setLatest(snapshot.edges, value);
}

export async function readSnapshot(
  graph: Graph,
  scope: Scope,
  signal: AbortSignal,
  maxPages = 200,
  pageSize = 200,
): Promise<Snapshot> {
  const snapshot: Snapshot = { nodeIds: new Set(), nodes: new Map(), edges: new Map() };
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    signal.throwIfAborted();
    const result = await graph.read(scope, { limit: pageSize, ...(cursor === undefined ? {} : { cursor }) }, signal);
    signal.throwIfAborted();
    for (const row of result.items) fold(snapshot, row);
    cursor = result.cursor;
    if (cursor === undefined) return snapshot;
    if (seen.has(cursor)) throw new Error("Repeated graph cursor");
    seen.add(cursor);
  }
  throw new Error("Graph pagination limit exceeded");
}

export async function load(runtime: Runtime, context: OperationContext) {
  const signal = AbortSignal.any([context.signal, runtime.signal]);
  signal.throwIfAborted();
  const scope = runtime.scope(context);
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return { scope, signal, snapshot: await readSnapshot(runtime.graph, scope, signal) };
}

export async function apply(
  graph: Graph,
  access: { scope: Scope; signal: AbortSignal },
  requestId: string,
  changes: readonly Change[],
  value: unknown,
) {
  access.signal.throwIfAborted();
  try {
    const result = await graph.apply(access.scope, requestId, changes, access.signal);
    if (result.outcome === "committed") return { outcome: result.outcome, value };
    if (result.outcome === "rolled_back") return { outcome: result.outcome };
  } catch {
    // A transport error cannot establish whether the write committed.
  }
  return { outcome: "unknown" as const };
}
