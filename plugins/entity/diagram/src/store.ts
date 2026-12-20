import type { Edge } from "@madarch/entity-runtime";
import type { ApplyOutcome, Change, Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
export const RELATION_RULES = Object.freeze({
  out: Object.freeze(["describes", "blocks", "depends_on"] as const),
  in: Object.freeze(["decides", "describes", "implements", "blocks", "depends_on"] as const),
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
interface MutableSnapshot<T extends EntityBase> {
  readonly nodeIds: Set<string>;
  readonly entities: Map<string, T>;
  readonly edges: Map<string, RelationEdge>;
}
const OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function shouldReplace(current: { readonly version: number } | undefined, next: { readonly version: number }): boolean {
  return !current || next.version >= current.version;
}
function isRelationEdge(val: Record<string, unknown>): val is Record<string, unknown> & RelationEdge {
  const relationType = val["relationType"];
  return (
    typeof val["id"] === "string" &&
    typeof relationType === "string" &&
    (RELATION_TYPES as readonly string[]).includes(relationType) &&
    typeof val["fromId"] === "string" &&
    typeof val["toId"] === "string" &&
    typeof val["active"] === "boolean" &&
    typeof val["version"] === "number"
  );
}
function foldNode<T extends EntityBase>(state: MutableSnapshot<T>, val: Record<string, unknown>, kind: string): void {
  const id = val["id"];
  if (typeof id !== "string") return;
  state.nodeIds.add(id);
  const version = val["version"];
  if (val["entityType"] !== kind || typeof version !== "number") return;
  const candidate = val as unknown as T;
  if (shouldReplace(state.entities.get(id), candidate)) state.entities.set(id, candidate);
}
function foldItem<T extends EntityBase>(state: MutableSnapshot<T>, item: unknown, expectedType: string): void {
  if (!isRecord(item) || !isRecord(item["value"])) return;
  const val = item["value"];
  if (item["kind"] === "node") foldNode(state, val, expectedType);
  else if (item["kind"] === "edge" && isRelationEdge(val) && shouldReplace(state.edges.get(val.id), val)) {
    state.edges.set(val.id, val);
  }
}
export function checkedScope(rt: EntityRuntime, context: OperationContext): { scope: Scope; signal: AbortSignal } {
  rt.assertActive();
  const signal = AbortSignal.any([rt.lifecycle, context.signal]);
  signal.throwIfAborted();
  const rawScope = rt.resolveScope(context);
  if (!rawScope.graphId || !rawScope.subject || !rawScope.revision) throw new Error("Forbidden");
  return { scope: { graphId: rawScope.graphId, subject: rawScope.subject, revision: rawScope.revision }, signal };
}
function snapshotQuery(type: string, filter: boolean | Query, maxPages: number, pageSize: number): Query {
  if (filter === false) return { limit: pageSize };
  return filter === true ? { nodeType: type, limit: maxPages * pageSize } : { ...filter, limit: maxPages * pageSize };
}
export async function loadSnapshot<T extends EntityBase>(
  rt: EntityRuntime,
  context: OperationContext,
  expectedType: string,
  filter: boolean | Query = false,
): Promise<{ readonly scope: Scope; readonly signal: AbortSignal; readonly snapshot: EntitySnapshot<T> }> {
  const { scope, signal } = checkedScope(rt, context);
  const state: MutableSnapshot<T> = { nodeIds: new Set(), entities: new Map(), edges: new Map() };
  const seen = new Set<string>();
  let query = snapshotQuery(expectedType, filter, rt.maxPages, rt.pageSize);
  for (let i = 0; i < (filter === false ? rt.maxPages : 1); i++) {
    signal.throwIfAborted();
    const { items, cursor } = await rt.backend.read(scope, query, signal);
    signal.throwIfAborted();
    for (const item of items) foldItem(state, item, expectedType);
    if (cursor === undefined || seen.has(cursor)) {
      rt.assertActive();
      return { scope, signal, snapshot: state };
    }
    seen.add(cursor);
    query = { ...query, cursor };
  }
  throw new Error("Graph pagination limit exceeded");
}
export async function loadByIds<T extends EntityBase>(
  rt: EntityRuntime,
  ctx: OperationContext,
  type: string,
  ids: readonly string[],
) {
  const { scope, signal } = checkedScope(rt, ctx);
  const state: MutableSnapshot<T> = { nodeIds: new Set(), entities: new Map(), edges: new Map() };
  for (const item of (await rt.backend.read(scope, { ids: [...new Set(ids)] }, signal)).items)
    foldItem(state, item, type);
  signal.throwIfAborted();
  rt.assertActive();
  return { scope, signal, snapshot: state };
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
