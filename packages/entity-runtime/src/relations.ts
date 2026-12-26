import { operationActor, PublicOperationError, type OperationContext } from "@madarch/contract-operations";
import {
  apply,
  checkAccess,
  readByIds,
  readSnapshot,
  type Access,
  type Edge,
  type RecordData,
  type Runtime,
  type Snapshot,
} from "./graph.ts";
import { batchEntries, commitBatch, remember, type Prepared } from "./batch.ts";
import { edgeId as hashId } from "./identity.ts";
import { sameProps, splitProvenance, string, type EntitySchema, type RelationRules } from "./schema.ts";
export interface RelationRule {
  readonly prefix: string;
  readonly kind?: string;
  readonly keyEdge?: { readonly relationType: string };
  readonly relations: RelationRules;
}
export type EdgeIdFn = (rel: string, fromId: string, toId: string) => string | undefined | Promise<string | undefined>;
export const checkId = (v: unknown): string => {
  const s = string(v);
  if (!/^[a-z0-9][a-z0-9._:-]*$/.test(s)) throw new Error(`Invalid id: ${s}`);
  return s;
};
export const touching = (sn: Snapshot, id: string, side: "fromId" | "toId") =>
  [...sn.edges.values()].filter((e) => e.active && e[side] === id);
const hasOwner = (r: RelationRule, type: string, fk: string, tk: string) =>
  (fk === r.prefix && r.relations.out.includes(type)) || (tk === r.prefix && r.relations.in.includes(type));
const checkEndpoints = (ep: RelationRules["endpoints"], type: string, fk: string, tk: string) => {
  const rule = ep && Object.hasOwn(ep, type) ? ep[type] : undefined;
  if (rule && (!rule[0].includes(fk) || !rule[1].includes(tk))) throw new Error("Invalid relation direction");
};
const checkFieldValues = (
  node: RecordData | undefined,
  rules: Readonly<Record<string, readonly string[]>> | undefined,
  side: string,
) => {
  if (!rules) return;
  for (const [field, allowed] of Object.entries(rules)) {
    const val = typeof node?.[field] === "string" ? node[field] : "";
    if (!allowed.includes(val)) throw new Error(`Invalid relation ${side} ${field}: ${val || "unknown"}`);
  }
};
const checkEndpointValues = (
  ev: RelationRules["endpointValues"],
  type: string,
  fromNode: RecordData | undefined,
  toNode: RecordData | undefined,
) => {
  const rule = ev && Object.hasOwn(ev, type) ? ev[type] : undefined;
  if (!rule) return;
  checkFieldValues(fromNode, rule.from, "from");
  checkFieldValues(toNode, rule.to, "to");
};
function validateLink(r: RelationRule, sn: Snapshot, { relationType, fromId, toId }: Target["link"], on: boolean) {
  const [fromNode, toNode] = [sn.nodes.get(fromId), sn.nodes.get(toId)];
  const [fk, tk] = [fromNode?.entityType, toNode?.entityType];
  if (!fk || !tk || fromId === toId) throw new Error("Invalid relation endpoints");
  if (!hasOwner(r, relationType, fk, tk)) throw new Error("Relation not permitted by entity schema");
  if (on) {
    checkEndpoints(r.relations.endpoints, relationType, fk, tk);
    checkEndpointValues(r.relations.endpointValues, relationType, fromNode, toNode);
  }
}
const parseNote = (v: unknown): string | undefined => {
  if (v === undefined || typeof v === "string") return v;
  throw new Error("note must be a string");
};
const idFor = async (r: RelationRules, rel: string, f: string, t: string, makeId?: EdgeIdFn) =>
  r.legacyIds?.includes(rel) ? `${rel}:${f}:${t}` : ((await makeId?.(rel, f, t)) ?? hashId(rel, f, t));
const managedRelation = (rules: RelationRules, type: string) =>
  Object.hasOwn(rules.required ?? {}, type) || rules.managed?.includes(type);
function checkMutable(r: RelationRule, relationType: string) {
  if (r.keyEdge?.relationType === relationType || r.relations.keyOnly?.includes(relationType))
    throw new Error("Key relations are set at creation");
  if (managedRelation(r.relations, relationType))
    throw new PublicOperationError("validation", `Required relation ${relationType} must be set through create/upsert`);
}
async function relTarget(r: RelationRule, input: RecordData, makeId?: EdgeIdFn) {
  const { fields, prov } = splitProvenance(input, "fields" in r ? (r as EntitySchema) : undefined);
  const relationType = string(fields["relationType"]);
  checkMutable(r, relationType);
  const [fromId, toId, note] = [checkId(fields["fromId"]), checkId(fields["toId"]), parseNote(fields["note"])];
  const id = await idFor(r.relations, relationType, fromId, toId, makeId);
  return { link: { relationType, fromId, toId }, prov, note, id };
}
type Target = Awaited<ReturnType<typeof relTarget>>;
const mergeData = (t: Target, prev: Edge | undefined): RecordData => {
  const note = t.note ?? prev?.["note"];
  const ev = Object.hasOwn(t.prov, "evidence") ? t.prov["evidence"] : (prev?.["evidence"] ?? null);
  return { ...t.prov, ...(note === undefined ? {} : { note }), evidence: ev };
};
const buildEdge = (prev: Edge | undefined, t: Target, m: RecordData, now: string, actor: string, active: boolean) => ({
  ...(prev ?? {}),
  ...m,
  updatedAt: now,
  updatedBy: actor,
  ...t.link,
  id: t.id,
  active,
  createdAt: prev ? prev["createdAt"] : now,
  version: prev ? Number(prev["version"] ?? 0) + 1 : 1,
});
const preservedPrev = (prev: Edge | undefined, t: Target): Edge | undefined =>
  prev !== undefined && t.prov["fillMode"] === "agent" && prev["fillMode"] === "deterministic" ? prev : undefined;
const same = (prev: Edge | undefined, active: boolean, merged: RecordData): prev is Edge =>
  active && prev?.active === true && sameProps(prev, merged, Object.keys(merged));
const targetIds = ({ id, link: { fromId, toId } }: Target) => [`node:${fromId}`, `node:${toId}`, `edge:${id}`];
function prepare(
  r: RelationRule,
  sn: Snapshot,
  t: Target,
  ctx: { now: string; actor: string; active: boolean },
): Prepared {
  const { now, actor, active } = ctx;
  validateLink(r, sn, t.link, active);
  const prev = sn.edges.get(t.id);
  const kept = preservedPrev(prev, t);
  if (!kept && !active && !prev?.active) throw new Error("Active relation not found");
  const data = mergeData(t, prev);
  const sameEdge = kept ?? (same(prev, active, data) ? prev : undefined);
  if (sameEdge)
    return { changes: [], item: { id: t.id, changed: false }, value: { relation: sameEdge, unchanged: true } };
  const edge: Edge = buildEdge(prev, t, data, now, actor, active);
  return {
    changes: [{ kind: "edge", value: edge }],
    item: { id: edge.id, changed: true },
    value: { relation: edge, unchanged: false },
  };
}
const outgoingTargets = (edges: Iterable<Edge>, rels: Set<string>, fromId: string, visited: Set<string>) => {
  const next: string[] = [];
  for (const e of edges) {
    if (e.active && rels.has(e.relationType) && e.fromId === fromId && !visited.has(e.toId)) next.push(e.toId);
  }
  return next;
};
const hasCycle = (edges: Iterable<Edge>, relationType: string, fromId: string, toId: string): boolean => {
  const list = Array.isArray(edges) ? (edges as readonly Edge[]) : [...edges];
  const rels = new Set([relationType]);
  const visited = new Set<string>();
  const queue = [toId];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur === undefined) break;
    if (cur === fromId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    queue.push(...outgoingTargets(list, rels, cur, visited));
  }
  return false;
};
async function loadNodeEdges(rt: Runtime, a: Access, nodeId: string): Promise<Edge[]> {
  const sn = await readSnapshot(rt.graph, a.scope, a.signal, rt.maxPages, {
    edgeEndpointId: nodeId,
    limit: rt.pageSize ?? 200,
  });
  return [...sn.edges.values()];
}
async function loadAcyclicEdges(
  rt: Runtime,
  a: Access,
  acyclic: readonly string[] | undefined,
  targets: readonly Target[],
): Promise<Map<string, Edge>> {
  const edges = new Map<string, Edge>();
  if (!acyclic?.length) return edges;
  const rels = new Set(acyclic);
  const visited = new Set<string>();
  const queue = targets.filter((t) => rels.has(t.link.relationType)).map((t) => t.link.toId);
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur === undefined || visited.has(cur)) continue;
    visited.add(cur);
    const rows = await loadNodeEdges(rt, a, cur);
    for (const e of rows) edges.set(e.id, e);
    queue.push(...outgoingTargets(rows, rels, cur, visited));
  }
  return edges;
}
function checkAcyclic(
  r: RelationRule,
  sn: Snapshot,
  { relationType, fromId, toId }: Target["link"],
  preloaded?: Map<string, Edge>,
) {
  if (!r.relations.acyclic?.includes(relationType)) return;
  const merged = preloaded?.size ? new Map([...preloaded, ...sn.edges]) : sn.edges;
  if (hasCycle(merged.values(), relationType, fromId, toId)) {
    throw new PublicOperationError("validation", `Relation cycle detected for ${relationType}`);
  }
}
export const relationOpHandler =
  (rt: Runtime, r: RelationRule, active: boolean, makeId?: EdgeIdFn) => async (i: RecordData, c: OperationContext) => {
    const [a, reqId, t] = [checkAccess(rt, c), string(i["requestId"]), await relTarget(r, i, makeId)];
    const sn = await readByIds(rt.graph, a.scope, targetIds(t), a.signal);
    const preloaded = active ? await loadAcyclicEdges(rt, a, r.relations.acyclic, [t]) : undefined;
    if (active) checkAcyclic(r, sn, t.link, preloaded);
    const { changes, value } = prepare(r, sn, t, { now: rt.now(), actor: operationActor(c), active });
    return changes.length ? apply(rt.graph, a, reqId, changes, value) : { outcome: "committed" as const, value };
  };
export const relationBatch = (rt: Runtime, r: RelationRule) => async (i: RecordData, c: OperationContext) => {
  const a = checkAccess(rt, c);
  const targets = await Promise.all(batchEntries(i).map((row) => relTarget(r, row)));
  const preloaded = await loadAcyclicEdges(rt, a, r.relations.acyclic, targets);
  const ctx = { now: rt.now(), actor: operationActor(c), active: true };
  return commitBatch(rt.graph, a, i, targets.flatMap(targetIds), (sn) =>
    targets.map((t) => {
      checkAcyclic(r, sn, t.link, preloaded);
      return remember(sn, prepare(r, sn, t, ctx));
    }),
  );
};
