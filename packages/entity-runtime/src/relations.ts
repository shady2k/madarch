import { operationActor, PublicOperationError, type OperationContext } from "@madarch/contract-operations";
import { apply, checkAccess, readByIds, type Edge, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { batchEntries, commitBatch, remember, type Prepared } from "./batch.ts";
import { edgeId as hashId } from "./identity.ts";
import { withGroundingRelation, type GroundingPolicy } from "./grounding.ts";
import { sameProps, splitProvenance, string, type EntitySchema, type RelationRules } from "./schema.ts";
export interface RelationRule {
  readonly prefix: string;
  readonly kind?: string;
  readonly unscopedKey?: true;
  readonly keyEdge?: { readonly relationType: string; readonly optional?: boolean; readonly linkable?: true };
  readonly relations: RelationRules;
  readonly grounding?: GroundingPolicy;
}
export type EdgeIdFn = (rel: string, fromId: string, toId: string) => string | undefined | Promise<string | undefined>;
export const checkId = (s: string): string => {
  if (!/^[a-z0-9][a-z0-9._:-]*$/.test(s)) throw new Error(`Invalid id: ${s}`);
  return s;
};
const edgeOrder = (e: Edge) => (typeof e["order"] === "number" ? e["order"] : Number.MAX_SAFE_INTEGER);
export const compareRelationOrder = (a: Edge, b: Edge) => edgeOrder(a) - edgeOrder(b);
export const touching = (sn: Snapshot, id: string, side: "fromId" | "toId") =>
  [...sn.edges.values()].filter((e) => e.active && e[side] === id).sort(compareRelationOrder);
const nodeLabel = (node?: RecordData): string | undefined => {
  for (const key of ["title", "name"] as const) {
    const val = node?.[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return undefined;
};
export const enrichEdgeLabel = (edge: Edge, peer?: RecordData): Edge => {
  const existing = edge["label"];
  if (typeof existing === "string" && existing.trim()) return edge;
  const label = nodeLabel(peer);
  return label ? { ...edge, label } : edge;
};
const hasOwner = (prefix: string, relations: RelationRules, type: string, fk: string, tk: string) =>
  (fk === prefix && relations.out.includes(type)) || (tk === prefix && relations.in.includes(type));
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
function checkExactEndpoints(r: RelationRule, relation: string, from: string, to: string) {
  if (from !== r.prefix) return;
  const exact = r.relations.exact?.filter((edge) => edge.relation === relation);
  if (exact?.length && !exact.some((edge) => edge.to === to)) throw new Error("Invalid relation direction");
}

function validateLink(r: RelationRule, sn: Snapshot, { relationType, fromId, toId }: Target["link"], on: boolean) {
  const [fromNode, toNode] = [sn.nodes.get(fromId), sn.nodes.get(toId)];
  const [fk, tk] = [fromNode?.entityType, toNode?.entityType];
  if (!fk || !tk || fromId === toId) throw new Error("Invalid relation endpoints");
  const relations = withGroundingRelation(r);
  if (!hasOwner(r.prefix, relations, relationType, fk, tk)) throw new Error("Relation not permitted by entity schema");
  if (on) {
    checkExactEndpoints(r, relationType, fk, tk);
    checkEndpoints(relations.endpoints, relationType, fk, tk);
    checkEndpointValues(relations.endpointValues, relationType, fromNode, toNode);
  }
}
const parseNote = (fields: RecordData): string | undefined => {
  const v = fields["note"];
  if (v === undefined || typeof v === "string") return v;
  throw new Error("note must be a string");
};
const idFor = async (r: RelationRules, rel: string, f: string, t: string, makeId?: EdgeIdFn) =>
  r.legacyIds?.includes(rel) ? `${rel}:${f}:${t}` : ((await makeId?.(rel, f, t)) ?? hashId(rel, f, t));
const managedRelation = (rules: RelationRules, type: string) =>
  Object.hasOwn(rules.required ?? {}, type) || rules.managed?.includes(type);
const isImmutableKeyEdge = (r: RelationRule, relationType: string) =>
  r.keyEdge?.relationType === relationType && !(r.unscopedKey && r.keyEdge.optional && r.keyEdge.linkable);
function checkMutable(r: RelationRule, relationType: string) {
  if (isImmutableKeyEdge(r, relationType) || r.relations.keyOnly?.includes(relationType))
    throw new Error("Key relations are set at creation");
  if (managedRelation(r.relations, relationType))
    throw new PublicOperationError("validation", `Required relation ${relationType} must be set through create/upsert`);
}
function parseOrder(fields: RecordData, ordered: boolean | undefined, active: boolean): number | undefined {
  const order = fields["order"];
  if (order === undefined) {
    if (ordered && active) throw new PublicOperationError("validation", "Relation order is required");
    return undefined;
  }
  if (!ordered || typeof order !== "number" || !Number.isSafeInteger(order) || order < 1)
    throw new PublicOperationError("validation", "Invalid relation order");
  return order;
}
async function relTarget(r: RelationRule, input: RecordData, active: boolean, makeId?: EdgeIdFn) {
  const { fields, prov } = splitProvenance(input, "fields" in r ? (r as EntitySchema) : undefined);
  const relationType = string(fields["relationType"]);
  checkMutable(r, relationType);
  const fromId = checkId(string(fields["fromId"]));
  const toId = checkId(string(fields["toId"]));
  const note = parseNote(fields);
  const order = parseOrder(fields, r.relations.ordered?.includes(relationType), active);
  const id = await idFor(r.relations, relationType, fromId, toId, makeId);
  const hash = id === `${relationType}:${fromId}:${toId}` ? await hashId(relationType, fromId, toId) : undefined;
  return {
    link: { relationType, fromId, toId },
    prov,
    note,
    order,
    id,
    ...(hash && hash !== id ? { altId: hash } : {}),
  };
}
type Target = Awaited<ReturnType<typeof relTarget>>;
const mergeData = (t: Target, prev: Edge | undefined): RecordData => {
  const note = t.note ?? prev?.["note"];
  const ev = Object.hasOwn(t.prov, "evidence") ? t.prov["evidence"] : (prev?.["evidence"] ?? null);
  return {
    ...t.prov,
    ...(note === undefined ? {} : { note }),
    ...(t.order === undefined ? {} : { order: t.order }),
    evidence: ev,
  };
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
const targetIds = ({ id, altId, link: { fromId, toId } }: Target) => [
  `node:${fromId}`,
  `node:${toId}`,
  `edge:${id}`,
  ...(altId ? [`edge:${altId}`] : []),
];
function resolvePrev(sn: Snapshot, t: Target): { id: string; prev: Edge | undefined } {
  const primary = sn.edges.get(t.id);
  if (primary?.active || !t.altId) return { id: t.id, prev: primary };
  const alt = sn.edges.get(t.altId);
  return alt?.active ? { id: alt.id, prev: alt } : { id: t.id, prev: primary };
}
function prepare(
  r: RelationRule,
  sn: Snapshot,
  t: Target,
  ctx: { now: string; actor: string; active: boolean },
): Prepared<{ relation: Edge; unchanged: boolean }> {
  const { now, actor, active } = ctx;
  validateLink(r, sn, t.link, active);
  const { id, prev } = resolvePrev(sn, t);
  const target = { ...t, id };
  const kept = preservedPrev(prev, target);
  if (!kept && !active && !prev?.active) throw new Error("Active relation not found");
  const data = mergeData(target, prev);
  const sameEdge = kept ?? (same(prev, active, data) ? prev : undefined);
  if (sameEdge) return { changes: [], item: { id, changed: false }, value: { relation: sameEdge, unchanged: true } };
  const edge: Edge = buildEdge(prev, target, data, now, actor, active);
  return {
    changes: [{ kind: "edge", value: edge }],
    item: { id: edge.id, changed: true },
    value: { relation: edge, unchanged: false },
  };
}
export const relationOpHandler =
  (rt: Runtime, r: RelationRule, active: boolean, makeId?: EdgeIdFn) => async (i: RecordData, c: OperationContext) => {
    const [a, reqId, t] = [checkAccess(rt, c), string(i["requestId"]), await relTarget(r, i, active, makeId)];
    const sn = await readByIds(rt.graph, a.scope, targetIds(t), a.signal);
    const { changes, value } = prepare(r, sn, t, { now: rt.now(), actor: operationActor(c), active });
    return changes.length ? apply(rt.graph, a, reqId, changes, value) : { outcome: "committed" as const, value };
  };
export const relationBatch = (rt: Runtime, r: RelationRule) => async (i: RecordData, c: OperationContext) => {
  const a = checkAccess(rt, c);
  const targets = await Promise.all(batchEntries(i).map((row) => relTarget(r, row, true)));
  const ctx = { now: rt.now(), actor: operationActor(c), active: true };
  return commitBatch(rt.graph, a, i, targets.flatMap(targetIds), (sn) =>
    targets.map((t) => remember(sn, prepare(r, sn, t, ctx))),
  );
};
