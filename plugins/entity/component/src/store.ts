import { readSnapshot, type Edge, type Node } from "@madarch/entity-runtime";
import type { ApplyOutcome, Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
export { safeApply } from "@madarch/entity-runtime";
export const IMPLEMENTED_BY = "component.implemented-by";
export const RELATION_RULES = Object.freeze({
  out: Object.freeze(["depends_on", "blocks", IMPLEMENTED_BY] as const),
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
    [IMPLEMENTED_BY]: Object.freeze([
      Object.freeze(["component"] as const),
      Object.freeze(["module"] as const),
    ] as const),
    "container.contains-component": Object.freeze([
      Object.freeze(["service"] as const),
      Object.freeze(["component"] as const),
    ] as const),
  }),
});
export const RELATION_TYPES = Object.freeze([...new Set([...RELATION_RULES.out, ...RELATION_RULES.in])]);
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
export interface EntitySnapshot<T extends EntityBase> {
  readonly nodeIds: ReadonlySet<string>;
  readonly nodes: ReadonlyMap<string, Node>;
  readonly entities: ReadonlyMap<string, T>;
  readonly edges: ReadonlyMap<string, Edge>;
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
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isEntity<T extends EntityBase>(
  value: Record<string, unknown>,
  expectedType: T["entityType"],
): value is Record<string, unknown> & T {
  return value["entityType"] === expectedType && typeof value["version"] === "number";
}
export function checkedScope(rt: EntityRuntime, context: OperationContext): { scope: Scope; signal: AbortSignal } {
  rt.assertActive();
  const signal = AbortSignal.any([rt.lifecycle, context.signal]);
  signal.throwIfAborted();
  const rawScope = rt.resolveScope(context);
  if (!rawScope.graphId || !rawScope.subject || !rawScope.revision) throw new Error("Forbidden");
  return { scope: { graphId: rawScope.graphId, subject: rawScope.subject, revision: rawScope.revision }, signal };
}
const nv = (i: unknown) => (isRecord(i) && isRecord(i["value"]) && i["kind"] === "node" ? i["value"] : undefined);
async function filterAllowed<T extends EntityBase>(
  rt: EntityRuntime,
  scope: Scope,
  signal: AbortSignal,
  snapshot: EntitySnapshot<T>,
  context: OperationContext,
): Promise<EntitySnapshot<T>> {
  const allowed = context.allowedTypes;
  if (!allowed || allowed.includes("*")) return snapshot;
  const keep = new Set(allowed);
  const types = new Map<string, string>([...snapshot.nodes].map(([id, n]) => [id, n.entityType]));
  const ids = [...new Set([...snapshot.nodeIds, ...[...snapshot.edges.values()].flatMap((e) => [e.fromId, e.toId])])];
  const unknown = ids.filter((id) => !types.has(id)).map((id) => `node:${id}`);
  if (unknown.length) {
    const page = await rt.backend.read(scope, { ids: unknown }, signal);
    signal.throwIfAborted();
    for (const i of page.items) {
      const v = nv(i);
      if (v && typeof v["id"] === "string" && typeof v["entityType"] === "string") types.set(v["id"], v["entityType"]);
    }
  }
  const ok = (id: string) => keep.has(types.get(id) ?? "");
  const nodes = new Map([...snapshot.nodes].filter(([id]) => ok(id)));
  const entities = new Map([...snapshot.entities].filter(([id]) => ok(id)));
  const edges = new Map([...snapshot.edges].filter(([, e]) => ok(e.fromId) && ok(e.toId)));
  const nodeIds = new Set([...snapshot.nodeIds].filter(ok));
  return { ...snapshot, nodeIds, nodes, entities, edges };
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
    if (isEntity<T>(node, expectedType)) entities.set(node.id, node);
  }
  rt.assertActive();
  const base = { nodeIds: raw.nodeIds, nodes: raw.nodes, entities, edges: raw.edges };
  return { scope, signal, snapshot: await filterAllowed(rt, scope, signal, base, context) };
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
  if (isEntity<T>(val, expectedType) && isNewer(state.entities.get(id), val)) state.entities.set(id, val);
}
function foldEdge(edges: Map<string, Edge>, val: Record<string, unknown>): void {
  if (isEdgeLike(val) && isNewer(edges.get(val.id), val)) edges.set(val.id, val);
}
function foldItem<T extends EntityBase>(
  state: { nodeIds: Set<string>; nodes: Map<string, Node>; entities: Map<string, T>; edges: Map<string, Edge> },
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
  const edges = new Map<string, Edge>();
  const page = await rt.backend.read(scope, { ids: [...new Set(ids)] }, signal);
  signal.throwIfAborted();
  const state = { nodeIds, nodes, entities, edges };
  for (const item of page.items) foldItem(state, item, expectedType);
  rt.assertActive();
  const snapshot = await filterAllowed(rt, scope, signal, { nodeIds, nodes, entities, edges }, context);
  return { scope, signal, snapshot };
}
export function settle(outcome: ApplyOutcome["outcome"], value: unknown) {
  return outcome === "committed" ? Object.freeze({ outcome, value }) : Object.freeze({ outcome });
}
export function initCounts<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<T, number>;
}
