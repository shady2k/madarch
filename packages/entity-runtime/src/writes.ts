import type { OperationContext } from "@madarch/contract-operations";
import { apply, readByIds, type Node, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { edgeId, entityId, keyOwner, keyRelation } from "./identity.ts";
import * as S from "./schema.ts";
type Access = { scope: ReturnType<Runtime["scope"]>; signal: AbortSignal };
type Meta = { updatedAt: string; updatedBy: string };
const chkOwner = (s: S.EntitySchema, o: unknown) => {
  const r = o === undefined ? undefined : S.string(o);
  if (!s.keyEdge && r !== undefined) throw new Error("Unexpected ownerId");
  return r;
};
const keyEid = (s: S.EntitySchema, id: string, o?: string) =>
  !s.keyEdge || !o
    ? undefined
    : edgeId(s.keyEdge.relationType, ...(s.keyEdge.side === "from" ? ([id, o] as const) : ([o, id] as const)));
async function parseWrite(s: S.EntitySchema, input: RecordData) {
  const { requestId, ownerId, ownerEvidence, ...rest } = input;
  const { fields: raw, prov } = S.splitProvenance(rest, s);
  const [fields, ro] = [S.validateFields(s, raw, false), chkOwner(s, ownerId)];
  const id = await entityId(s.prefix, [...s.key.map((k) => fields[k]), ro ?? null]);
  return { requestId: S.string(requestId), ro, ownerEvidence, fields, prov, id, keyEdgeId: await keyEid(s, id, ro) };
}
type PW = Awaited<ReturnType<typeof parseWrite>>;
async function ownerLink(s: S.EntitySchema, p: PW, owner: string | undefined, meta: Meta) {
  if (!s.keyEdge || !owner) {
    if (p.ownerEvidence !== undefined) throw new Error("Unexpected ownerEvidence");
    return [];
  }
  const evidence = p.ownerEvidence === undefined ? (p.prov["evidence"] ?? null) : S.parseEvidence(p.ownerEvidence);
  return [{ kind: "edge", value: { ...(await keyRelation(s.keyEdge, p.id, owner, meta)), ...p.prov, evidence } }];
}
const sameEdge = (sn: Snapshot, l: { value: { id: string } & RecordData } | undefined, prov: RecordData) => {
  const prev = l ? sn.edges.get(l.value.id) : undefined;
  return !l || Boolean(prev?.active && S.sameProps(prev, l.value, ["evidence", ...Object.keys(prov)]));
};
const checkCur = (s: S.EntitySchema, cur: Node | undefined, id: string, upsert: boolean): void => {
  if (cur && !upsert) throw new Error(`Entity already exists: ${id}`);
  if (cur && cur.entityType !== s.prefix) throw new Error(`Entity type conflict: ${id}`);
};
const mkNode = (s: S.EntitySchema, p: PW, cand: RecordData, meta: Meta, cur?: Node): Node => ({
  ...cur,
  ...cand,
  ...meta,
  id: p.id,
  entityType: s.prefix,
  title: S.string(p.fields[s.titleField]),
  createdAt: cur?.["createdAt"] ?? meta.updatedAt,
  version: cur ? Number(cur["version"] ?? 0) + 1 : 1,
});
const idsOf = (p: PW) => [
  `node:${p.id}`,
  ...(p.ro ? [`node:${p.ro}`] : []),
  ...(p.keyEdgeId ? [`edge:${p.keyEdgeId}`] : []),
];
const preserved = (current: Node | undefined, incoming: RecordData) =>
  current?.["fillMode"] === "deterministic" && incoming["fillMode"] === "agent" ? current : undefined;
const unchanged = (entity: Node) => ({ outcome: "committed" as const, value: { entity, unchanged: true } });
export const writeHandler =
  (rt: Runtime, s: S.EntitySchema, upsert: boolean) => async (i: RecordData, a: Access, c: OperationContext) => {
    const p = await parseWrite(s, i);
    const snap = await readByIds(rt.graph, a.scope, idsOf(p), a.signal);
    const [owner, cur] = [s.keyEdge ? keyOwner(snap, s.keyEdge, p.ro) : undefined, snap.nodes.get(p.id)];
    checkCur(s, cur, p.id, upsert);
    const protectedEntity = preserved(cur, p.prov);
    if (protectedEntity) return unchanged(protectedEntity);
    const meta = { updatedAt: rt.now(), updatedBy: c.principal.id };
    const [links, cand] = [await ownerLink(s, p, owner, meta), { ...p.fields, ...p.prov }];
    const ok = upsert && sameEdge(snap, links[0], p.prov);
    if (ok && cur && S.sameProps(cur, cand, [...Object.keys(s.fields), ...Object.keys(p.prov)])) return unchanged(cur);
    const entity = mkNode(s, p, cand, meta, cur);
    return apply(rt.graph, a, p.requestId, [{ kind: "node", value: entity }, ...(ok ? [] : links)], { entity });
  };
