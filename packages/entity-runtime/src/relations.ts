import type { OperationContext } from "@madarch/contract-operations";
import { apply, checkAccess, readByIds, type Edge, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { edgeId as hashId } from "./identity.ts";
import { sameProps, splitProvenance, string, type EntitySchema, type RelationRules } from "./schema.ts";
export interface RelationRule {
  readonly prefix: string;
  readonly kind?: string;
  readonly keyEdge?: { readonly relationType: string };
  readonly relations: RelationRules;
}
export type EdgeIdFn = (rel: string, fromId: string, toId: string) => string | Promise<string>;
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
function validateLink(r: RelationRule, sn: Snapshot, type: string, from: string, to: string): void {
  const [fk, tk] = [sn.nodes.get(from)?.entityType, sn.nodes.get(to)?.entityType];
  if (!fk || !tk || from === to) throw new Error("Invalid relation endpoints");
  if (!hasOwner(r, type, fk, tk)) throw new Error("Relation not permitted by entity schema");
  checkEndpoints(r.relations.endpoints, type, fk, tk);
}
const parseNote = (v: unknown): string | undefined => {
  if (v !== undefined && typeof v !== "string") throw new Error("note must be a string");
  return v;
};
const relationId = (r: RelationRule, makeId: EdgeIdFn, rel: string, from: string, to: string) =>
  r.relations.legacyIds?.includes(rel) ? `${rel}:${from}:${to}` : makeId(rel, from, to);
async function relTarget(r: RelationRule, input: RecordData, makeId: EdgeIdFn = hashId) {
  const { fields, prov } = splitProvenance(input, "fields" in r ? (r as EntitySchema) : undefined);
  const relationType = string(fields["relationType"]);
  if (r.keyEdge?.relationType === relationType || r.relations.keyOnly?.includes(relationType))
    throw new Error("Key relations are set at creation");
  const [fromId, toId, note] = [checkId(fields["fromId"]), checkId(fields["toId"]), parseNote(fields["note"])];
  const id = await relationId(r, makeId, relationType, fromId, toId);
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
const sameActive = (prev: Edge | undefined, merged: RecordData): Edge | undefined =>
  prev?.active === true && sameProps(prev, merged, Object.keys(merged)) ? prev : undefined;
export const relationOpHandler =
  (rt: Runtime, r: RelationRule, active: boolean, makeId?: EdgeIdFn) => async (i: RecordData, c: OperationContext) => {
    const [a, reqId, t] = [checkAccess(rt, c), string(i["requestId"]), await relTarget(r, i, makeId)];
    const ids = [`node:${t.link.fromId}`, `node:${t.link.toId}`, `edge:${t.id}`];
    const sn = await readByIds(rt.graph, a.scope, ids, a.signal);
    validateLink(r, sn, t.link.relationType, t.link.fromId, t.link.toId);
    const prev = sn.edges.get(t.id);
    const kept = preservedPrev(prev, t);
    if (kept) return { outcome: "committed" as const, value: { relation: kept, unchanged: true } };
    if (!active && !prev?.active) throw new Error("Active relation not found");
    const merged = mergeData(t, prev);
    const same = sameActive(prev, merged);
    if (active && same) return { outcome: "committed" as const, value: { relation: same, unchanged: true } };
    const edge: Edge = buildEdge(prev, t, merged, rt.now(), c.principal.id, active);
    return apply(rt.graph, a, reqId, [{ kind: "edge", value: edge }], { relation: edge, unchanged: false });
  };
