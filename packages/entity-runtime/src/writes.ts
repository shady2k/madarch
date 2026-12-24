import type { OperationContext } from "@madarch/contract-operations";
import { apply, readByIds, type Access, type Node, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { edgeId, keyId, keyOwner, keyRelation } from "./identity.ts";
import { resolveWriteTarget } from "./legacy-key.ts";
import { requiredChanges } from "./required-relations.ts";
import * as S from "./schema.ts";
type Meta = { updatedAt: string; updatedBy: string };
const keyEid = (s: S.EntitySchema, id: string, o?: string) =>
  !s.keyEdge || !o
    ? undefined
    : edgeId(s.keyEdge.relationType, ...(s.keyEdge.side === "from" ? ([id, o] as const) : ([o, id] as const)));
async function parseWrite(s: S.EntitySchema, input: RecordData) {
  const { requestId, ownerId, ownerEvidence, ...rest } = input;
  const required = s.relations.required ? S.record(rest["requiredRelations"] ?? {}) : undefined;
  if (required) delete rest["requiredRelations"];
  const { fields: raw, prov } = S.splitProvenance(rest, s);
  const fields = S.validateFields(s, raw, false);
  const ro = S.parseOwner(s, ownerId);
  const id = await keyId(
    s,
    s.key.map((k) => fields[k]),
    ro,
  );
  return { requestId: S.string(requestId), ro, ownerEvidence, required, fields, prov, id, keyEdgeId: await keyEid(s, id, ro) };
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
type Link = { value: { id: string } & RecordData };
const sameEdge = (up: boolean, sn: Snapshot, l: Link | undefined, prov: RecordData) => {
  const prev = l ? sn.edges.get(l.value.id) : undefined;
  return up && (!l || Boolean(prev?.active && S.sameProps(prev, l.value, ["evidence", ...Object.keys(prov)])));
};
const checkCur = (s: S.EntitySchema, cur: Node | undefined, id: string, upsert: boolean): void => {
  if (cur && !upsert) throw new Error(`Entity already exists: ${id}`);
  if (cur && cur.entityType !== s.prefix) throw new Error(`Entity type conflict: ${id}`);
};
const mkNode = (s: S.EntitySchema, p: PW, id: string, cand: RecordData, meta: Meta, cur?: Node): Node => ({
  ...cur,
  ...cand,
  ...meta,
  id,
  entityType: s.prefix,
  title: S.string(p.fields[s.titleField]),
  createdAt: cur?.["createdAt"] ?? meta.updatedAt,
  version: cur ? Number(cur["version"] ?? 0) + 1 : 1,
});
const idsOf = ({ id, ro, keyEdgeId }: PW) => [
  `node:${id}`,
  ...(ro ? [`node:${ro}`] : []),
  ...(keyEdgeId ? [`edge:${keyEdgeId}`] : []),
];
const unchanged = (entity: Node) => ({ outcome: "committed" as const, value: { entity, unchanged: true } });
const det = (c: Node | undefined, v: unknown) => (c?.["fillMode"] === "deterministic" && v === "agent" ? c : undefined);
export const writeHandler =
  (rt: Runtime, s: S.EntitySchema, upsert: boolean) => async (i: RecordData, a: Access, c: OperationContext) => {
    const p = await parseWrite(s, i);
    const snap = await readByIds(rt.graph, a.scope, idsOf(p), a.signal);
    const owner = s.keyEdge ? keyOwner(snap, s.keyEdge, p.ro) : undefined;
    const hit = s.legacyKey
      ? await resolveWriteTarget(rt, a, s, p.fields, p.id)
      : { id: p.id, cur: snap.nodes.get(p.id) };
    checkCur(s, hit.cur, hit.id, upsert);
    const meta = { updatedAt: rt.now(), updatedBy: c.principal.id };
    const required = p.required && (await requiredChanges(rt, a, s, p.required, hit.id, owner, meta, p.prov));
    const kept = det(hit.cur, p.prov["fillMode"]);
    if (kept) return unchanged(kept);
    const [links, cand] = [await ownerLink(s, p, owner, meta), { ...p.fields, ...p.prov }];
    const ok = sameEdge(upsert, snap, links[0], p.prov);
    const fields = [...Object.keys(s.fields), ...Object.keys(p.prov)];
    if (ok && !required?.length && hit.cur && S.sameProps(hit.cur, cand, fields)) return unchanged(hit.cur);
    const entity = mkNode(s, p, hit.id, cand, meta, hit.cur);
    const changes = [{ kind: "node" as const, value: entity }, ...(ok ? [] : links), ...(required ?? [])];
    return apply(rt.graph, a, p.requestId, changes, { entity, unchanged: false });
  };
