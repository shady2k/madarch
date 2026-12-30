import { readSnapshot, type Edge, type IdPrefixOverrides } from "@madarch/entity-runtime";
import type { ApplyOutcome, Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
export { safeApply } from "@madarch/entity-runtime";
const IMPLEMENTS_TARGETS = [
  "requirement",
  "feature",
  "defect",
  "incident",
  "technical-debt",
  "research",
  "component",
  "user-story",
  "use-case",
  "api-operation",
  "diagram",
  "adr",
] as const;

export const RELATION_RULES = Object.freeze({
  acyclic: Object.freeze(["partOf"] as const),
  exact: Object.freeze(
    IMPLEMENTS_TARGETS.map((to) =>
      Object.freeze({
        relation: "implements",
        to,
        labels: { en: ["Implements", "Implemented by"], ru: ["Реализует", "Реализуется"] } as const,
      }),
    ),
  ),
  out: Object.freeze(["implements", "blocks", "depends_on", "partOf"] as const),
  in: Object.freeze(["verifies", "affects", "blocks", "decides", "describes", "depends_on", "implements"] as const),
  endpoints: {
    affects: [["open-question"], ["milestone", "requirement", "adr", "component", "task"]],
  } as const,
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
  readonly version?: number;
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
  readonly idPrefixes?: IdPrefixOverrides;
}
type MutableSnapshot<T extends EntityBase> = {
  nodeIds: Set<string>;
  entities: Map<string, T>;
  edges: Map<string, RelationEdge>;
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const shouldReplace = (cur: { readonly version?: number } | undefined, next: { readonly version?: number }) =>
  !cur || (next.version ?? 0) >= (cur.version ?? 0);
const isRelationEdge = (v: Record<string, unknown>): v is Record<string, unknown> & RelationEdge =>
  ["id", "relationType", "fromId", "toId"].every((k) => typeof v[k] === "string") &&
  (RELATION_TYPES as readonly string[]).includes(v["relationType"] as string) &&
  typeof v["active"] === "boolean" &&
  (v["version"] === undefined || typeof v["version"] === "number");
const isEntity = <T extends EntityBase>(
  val: Record<string, unknown>,
  kind: T["entityType"],
): val is Record<string, unknown> & T => val["entityType"] === kind && typeof val["version"] === "number";
function foldNode<T extends EntityBase>(state: MutableSnapshot<T>, val: Record<string, unknown>, kind: string): void {
  const id = val["id"];
  if (typeof id !== "string") return;
  state.nodeIds.add(id);
  if (isEntity<T>(val, kind) && shouldReplace(state.entities.get(id), val)) state.entities.set(id, val);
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
function snapshotQuery(type: string, filter: boolean | Query, pageSize: number): Query {
  if (filter === false) return { limit: pageSize };
  return filter === true ? { nodeType: type, limit: pageSize } : { ...filter, limit: pageSize };
}
export async function loadSnapshot<T extends EntityBase>(
  rt: EntityRuntime,
  context: OperationContext,
  expectedType: string,
  filter: boolean | Query = false,
): Promise<{ readonly scope: Scope; readonly signal: AbortSignal; readonly snapshot: EntitySnapshot<T> }> {
  const { scope, signal } = checkedScope(rt, context);
  const query = snapshotQuery(expectedType, filter, rt.pageSize);
  const raw = await readSnapshot(rt.backend, scope, signal, rt.maxPages, query, context.principal.types);
  const state: MutableSnapshot<T> = { nodeIds: raw.nodeIds, entities: new Map(), edges: new Map() };
  for (const n of raw.nodes.values()) if (isEntity<T>(n, expectedType)) state.entities.set(n.id, n);
  for (const e of raw.edges.values()) if (isRelationEdge(e)) state.edges.set(e.id, e);
  rt.assertActive();
  return { scope, signal, snapshot: state };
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
export function settle(outcome: ApplyOutcome["outcome"], value: unknown) {
  return outcome === "committed" ? Object.freeze({ outcome, value }) : Object.freeze({ outcome });
}
export function initCounts<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<T, number>;
}
