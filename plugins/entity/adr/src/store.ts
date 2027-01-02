import { graphRow, type GraphRow, type Page } from "@madarch/contract-graph";
import type { Node } from "@madarch/entity-runtime";
import { readSnapshot, type IdPrefixOverrides } from "@madarch/entity-runtime";
import type { Edge } from "@madarch/entity-runtime";
import type { ApplyOutcome, Graph, Query, Scope } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
export { safeApply } from "@madarch/entity-runtime";
export const RELATION_RULES = Object.freeze({
  acyclic: ["supersedes"] as const,
  out: Object.freeze([
    "has-statement",
    "decides",
    "blocks",
    "depends_on",
    "partOf",
    "supersedes",
    "informs",
    "doc.adr-system",
  ] as const),
  in: Object.freeze([
    "verifies",
    "affects",
    "resolved-by",
    "based-on",
    "implements",
    "blocks",
    "describes",
    "depends_on",
    "supersedes",
  ] as const),
  exact: [
    {
      relation: "partOf",
      to: "milestone",
      labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
    },
    {
      relation: "supersedes",
      to: "adr",
      labels: { en: ["Supersedes", "Superseded by"], ru: ["Заменяет", "Заменено решением"] },
    },
    {
      relation: "doc.adr-system",
      to: "software-system",
      labels: {
        en: ["Belongs to software system", "Has ADR"],
        ru: ["Принадлежит программной системе", "Содержит ADR"],
      },
    },
    {
      relation: "informs",
      to: "research",
      labels: { en: ["Informs", "Informed by"], ru: ["Информирует", "Информировано"] },
    },
  ] as const,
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
  readonly createdBy?: string;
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
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly assertActive: () => void;
  readonly maxPages: number;
  readonly pageSize: number;
  readonly now: () => string;
  readonly idPrefixes?: IdPrefixOverrides;
}
interface MutableSnapshot<T extends EntityBase> {
  readonly nodeIds: Set<string>;
  readonly entities: Map<string, T>;
  readonly edges: Map<string, RelationEdge>;
}
function shouldReplace(current: { readonly version: number } | undefined, next: { readonly version: number }): boolean {
  return !current || next.version >= current.version;
}
const isRelationEdge = (v: GraphRow | Edge): v is RelationEdge =>
  ["id", "fromId", "toId"].every((k) => typeof v[k] === "string") &&
  typeof v["relationType"] === "string" &&
  (RELATION_TYPES as readonly string[]).includes(v["relationType"]) &&
  typeof v["active"] === "boolean" &&
  typeof v["version"] === "number";
export function isEntity<T extends EntityBase>(
  val: GraphRow | Node,
  kind: T["entityType"],
): val is T & (GraphRow | Node) {
  return val["entityType"] === kind && typeof val["version"] === "number";
}
function foldNode<T extends EntityBase>(state: MutableSnapshot<T>, val: GraphRow | Node, kind: string): void {
  const id = val["id"];
  if (typeof id !== "string") return;
  state.nodeIds.add(id);
  if (!isEntity<T>(val, kind)) return;
  if (shouldReplace(state.entities.get(id), val)) state.entities.set(id, val);
}
function foldItem<T extends EntityBase>(
  state: MutableSnapshot<T>,
  raw: Page["items"][number],
  expectedType: string,
): void {
  const item = graphRow.safeParse(raw).data;
  const val = graphRow.safeParse(item?.value).data;
  if (!item || !val) return;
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
  return {
    scope: {
      graphId: rawScope.graphId,
      subject: rawScope.subject,
      revision: rawScope.revision,
      ...(rawScope.audit ? { audit: rawScope.audit } : {}),
      ...(rawScope.trustedDeterministicImport ? { trustedDeterministicImport: true } : {}),
    },
    signal,
  };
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
export function settle<T>(outcome: ApplyOutcome["outcome"], value: T) {
  return outcome === "committed" ? Object.freeze({ outcome, value }) : Object.freeze({ outcome });
}
export function initCounts<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<T, number>;
}
