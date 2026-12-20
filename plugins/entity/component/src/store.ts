import { readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";
import type { ApplyOutcome, Change, Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
export const RELATION_RULES = Object.freeze({
  out: Object.freeze(["depends_on", "blocks"] as const),
  in: Object.freeze([
    "container.contains-component",
    "decides",
    "describes",
    "implements",
    "blocks",
    "depends_on",
  ] as const),
  keyOnly: Object.freeze(["container.contains-component"] as const),
  endpoints: Object.freeze({
    "container.contains-component": Object.freeze([
      Object.freeze(["service"] as const),
      Object.freeze(["component"] as const),
    ] as const),
  }),
});
export const RELATION_TYPES = Object.freeze([...new Set([...RELATION_RULES.out, ...RELATION_RULES.in])]);
type RelationType = (typeof RELATION_RULES.out)[number] | (typeof RELATION_RULES.in)[number];
export interface EntityBase {
  readonly id: string;
  readonly entityType: string;
  readonly title: string;
  readonly summary?: string;
  readonly body?: string;
  readonly tags: readonly string[];
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}
export type RelationEdge = Edge & {
  readonly relationType: RelationType;
  readonly note?: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
};
export interface EntitySnapshot<T extends EntityBase> {
  readonly nodeIds: ReadonlySet<string>;
  readonly nodes: ReadonlyMap<string, Node>;
  readonly entities: ReadonlyMap<string, T>;
  readonly edges: ReadonlyMap<string, RelationEdge>;
}
export interface EntityRuntime {
  readonly backend: Graph;
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly assertActive: () => void;
  readonly maxPages: number;
  readonly pageSize: number;
  readonly now: () => string;
}
const OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isRelationEdge(edge: Edge): edge is Edge & RelationEdge {
  const types = RELATION_TYPES as readonly string[];
  return types.includes(edge.relationType) && typeof edge["version"] === "number";
}
export function checkedScope(rt: EntityRuntime, context: OperationContext): { scope: Scope; signal: AbortSignal } {
  rt.assertActive();
  const signal = AbortSignal.any([rt.lifecycle, context.signal]);
  signal.throwIfAborted();
  const rawScope = rt.resolveScope(context);
  if (!rawScope.graphId || !rawScope.subject || !rawScope.revision) throw new Error("Forbidden");
  return { scope: { graphId: rawScope.graphId, subject: rawScope.subject, revision: rawScope.revision }, signal };
}
export async function loadSnapshot<T extends EntityBase>(
  rt: EntityRuntime,
  context: OperationContext,
  expectedType: string,
  filter: boolean | Query = false,
): Promise<{ readonly scope: Scope; readonly signal: AbortSignal; readonly snapshot: EntitySnapshot<T> }> {
  const { scope, signal } = checkedScope(rt, context);
  const query =
    filter === true
      ? { nodeType: expectedType, limit: rt.maxPages * rt.pageSize }
      : filter === false
        ? rt.pageSize
        : { ...filter, limit: rt.maxPages * rt.pageSize };
  const raw = await readSnapshot(rt.backend, scope, signal, filter === false ? rt.maxPages : 1, query);
  const entities = new Map<string, T>();
  for (const node of raw.nodes.values()) {
    if (node.entityType === expectedType && typeof node["version"] === "number") {
      entities.set(node.id, node as unknown as T);
    }
  }
  const edges = new Map(
    [...raw.edges].filter((entry): entry is [string, Edge & RelationEdge] => isRelationEdge(entry[1])),
  );
  rt.assertActive();
  return { scope, signal, snapshot: { nodeIds: raw.nodeIds, nodes: raw.nodes, entities, edges } };
}
function isNewer(current: unknown, next: Record<string, unknown>): boolean {
  if (typeof current !== "object" || current === null || !("version" in current)) return true;
  return Number(next["version"] ?? 0) >= Number(current.version ?? 0);
}
function isEdgeLike(val: Record<string, unknown>): val is Record<string, unknown> & Edge {
  const strKeys = ["id", "relationType", "fromId", "toId"].every((k) => typeof val[k] === "string");
  return strKeys && typeof val["active"] === "boolean";
}
function foldNode<T extends EntityBase>(
  state: { nodeIds: Set<string>; nodes: Map<string, Node>; entities: Map<string, T> },
  val: Record<string, unknown>,
  expectedType: string,
): void {
  const id = val["id"];
  if (typeof id !== "string") return;
  state.nodeIds.add(id);
  if (typeof val["entityType"] !== "string") return;
  if (isNewer(state.nodes.get(id), val)) state.nodes.set(id, val as Node);
  const match = val["entityType"] === expectedType && typeof val["version"] === "number";
  if (match && isNewer(state.entities.get(id), val)) state.entities.set(id, val as unknown as T);
}
function foldEdge(edges: Map<string, RelationEdge>, val: Record<string, unknown>): void {
  if (isEdgeLike(val) && isRelationEdge(val) && isNewer(edges.get(val.id), val)) edges.set(val.id, val);
}
function foldItem<T extends EntityBase>(
  state: { nodeIds: Set<string>; nodes: Map<string, Node>; entities: Map<string, T>; edges: Map<string, RelationEdge> },
  item: unknown,
  expectedType: string,
): void {
  if (!isRecord(item) || !isRecord(item["value"])) return;
  if (item["kind"] === "node") foldNode(state, item["value"], expectedType);
  else if (item["kind"] === "edge") foldEdge(state.edges, item["value"]);
}
export async function loadByIds<T extends EntityBase>(
  rt: EntityRuntime,
  context: OperationContext,
  expectedType: string,
  ids: readonly string[],
): Promise<{ readonly scope: Scope; readonly signal: AbortSignal; readonly snapshot: EntitySnapshot<T> }> {
  const { scope, signal } = checkedScope(rt, context);
  const nodeIds = new Set<string>();
  const nodes = new Map<string, Node>();
  const entities = new Map<string, T>();
  const edges = new Map<string, RelationEdge>();
  const page = await rt.backend.read(scope, { ids: [...new Set(ids)] }, signal);
  signal.throwIfAborted();
  const state = { nodeIds, nodes, entities, edges };
  for (const item of page.items) foldItem(state, item, expectedType);
  rt.assertActive();
  return { scope, signal, snapshot: { nodeIds, nodes, entities, edges } };
}
function extractOutcome(value: unknown): ApplyOutcome {
  if (isRecord(value) && typeof value["outcome"] === "string" && OUTCOMES.has(value["outcome"])) {
    return Object.freeze({ outcome: value["outcome"] as ApplyOutcome["outcome"] });
  }
  return Object.freeze({ outcome: "unknown" as const });
}
export async function safeApply(
  backend: Graph,
  scope: Scope,
  requestId: string,
  changes: readonly Change[],
  signal: AbortSignal,
): Promise<ApplyOutcome> {
  try {
    return extractOutcome(await backend.apply(scope, requestId, changes, signal));
  } catch {
    return Object.freeze({ outcome: "unknown" as const });
  }
}
export function settle(outcome: ApplyOutcome["outcome"], value: unknown) {
  return outcome === "committed" ? Object.freeze({ outcome, value }) : Object.freeze({ outcome });
}
export function initCounts<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<T, number>;
}
