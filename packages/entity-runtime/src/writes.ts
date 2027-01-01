import type { OperationContext } from "@madarch/contract-operations";
import { apply, readByIds, type Access, type Node, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { batchEntries, commitBatch, remember, type Prepared } from "./batch.ts";
import { edgeId, entityId, keyId, keyOwner, keyRelationAtId } from "./identity.ts";
import { resolveWriteTarget } from "./legacy-key.ts";
import { planRequired, requiredChanges } from "./required-relations.ts";
import * as S from "./schema.ts";
import { assertHumanTitle } from "./title.ts";
type Meta = { updatedAt: string; updatedBy: string };
const keyEid = (s: S.EntitySchema, id: string, o?: string) =>
  !s.keyEdge || !o
    ? undefined
    : edgeId(s.keyEdge.relationType, ...(s.keyEdge.side === "from" ? ([id, o] as const) : ([o, id] as const)));
function parseRequired(s: S.EntitySchema, raw: unknown) {
  if (s.relations.required) return S.record(raw ?? {});
  if (raw !== undefined) throw new Error("Unexpected requiredRelations");
  return undefined;
}
async function parseWrite(s: S.EntitySchema, input: RecordData) {
  const { ownerId, ownerEvidence, requiredRelations, ...rest } = input;
  const required = parseRequired(s, requiredRelations);
  const { fields: raw, prov } = S.splitProvenance(rest, s);
  const fields = S.validateFields(s, raw, false);
  assertHumanTitle(s, fields[s.titleField]);
  const ro = S.parseOwner(s, ownerId);
  if (!ro && s.keyEdge?.requiredForFill && prov["fillMode"] !== undefined) throw new Error("Fill requires an owner");
  const keys = s.key.map((k) => fields[k]);
  const id = await keyId(s, keys, ro);
  const legacyId = s.legacyUnscopedId ? await entityId(s.prefix, [...keys, null]) : undefined;
  return { legacyId, ro, ownerEvidence, required, fields, prov, id, keyEdgeId: await keyEid(s, id, ro) };
}
type PW = Awaited<ReturnType<typeof parseWrite>>;
function ownerLink(s: S.EntitySchema, p: PW, owner: string | undefined, meta: Meta) {
  if (!s.keyEdge || !owner) {
    if (p.ownerEvidence !== undefined) throw new Error("Unexpected ownerEvidence");
    return [];
  }
  const evidence = p.ownerEvidence === undefined ? (p.prov["evidence"] ?? null) : S.parseEvidence(p.ownerEvidence);
  return [
    {
      kind: "edge",
      value: { ...keyRelationAtId(s.keyEdge, p.id, owner, S.string(p.keyEdgeId), meta), ...p.prov, evidence },
    },
  ];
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
const idsOf = ({ id, ro, keyEdgeId, legacyId }: PW) => [
  `node:${id}`,
  ...(legacyId ? [`node:${legacyId}`] : []),
  ...(ro ? [`node:${ro}`] : []),
  ...(keyEdgeId ? [`edge:${keyEdgeId}`] : []),
];
const det = (c: Node | undefined, v: unknown) => (c?.["fillMode"] === "deterministic" && v === "agent" ? c : undefined);
const sameNode = (s: S.EntitySchema, p: PW, cur: Node | undefined, cand: RecordData): cur is Node =>
  cur !== undefined && S.sameProps(cur, cand, [...Object.keys(s.fields), ...Object.keys(p.prov)]);
function checkedOwner(s: S.EntitySchema, p: PW, snap: Snapshot, cur?: Node) {
  if (p.legacyId && snap.nodes.has(p.legacyId))
    throw new Error(`Unscoped entity requires owner reconciliation: ${p.legacyId}`);
  if (cur && cur.entityType !== s.prefix) checkCur(s, cur, p.id, true);
  return s.keyEdge ? keyOwner(snap, s.keyEdge, p.ro) : undefined;
}
const retained = (upsert: boolean, cur: Node | undefined, mode: unknown) => (upsert ? det(cur, mode) : undefined);
const allowsUnchanged = (s: S.EntitySchema, upsert: boolean) => upsert || s.idempotentCreate === true;
const writeIds = (p: PW, plan?: Awaited<ReturnType<typeof planRequired>>) => [...idsOf(p), ...(plan?.ids ?? [])];
const relationPlan = (rt: Runtime, a: Access, s: S.EntitySchema, p: PW, id = p.id) =>
  p.required && planRequired(rt, a, s, p.required, id, p.ro);
function prepare(
  s: S.EntitySchema,
  p: PW,
  snap: Snapshot,
  meta: Meta,
  upsert: boolean,
  id = p.id,
  cur = snap.nodes.get(id),
  plan?: Awaited<ReturnType<typeof planRequired>>,
): Prepared {
  const owner = checkedOwner(s, p, snap, cur);
  const kept = retained(upsert, cur, p.prov["fillMode"]);
  const required = requiredChanges(plan, snap, id, owner, meta, p.prov);
  if (kept) return { changes: [], item: { id, changed: false }, value: { entity: kept, unchanged: true } };
  const [links, cand] = [ownerLink(s, p, owner, meta), { ...p.fields, ...p.prov }];
  const ok = sameEdge(allowsUnchanged(s, upsert), snap, links[0], p.prov);
  if (ok && !required.length && sameNode(s, p, cur, cand))
    return { changes: [], item: { id, changed: false }, value: { entity: cur, unchanged: true } };
  checkCur(s, cur, id, upsert);
  const entity = mkNode(s, p, id, cand, meta, cur);
  const changes = [{ kind: "node", value: entity }, ...(ok ? [] : links), ...required];
  return { changes, item: { id, changed: true }, value: { entity, unchanged: false } };
}
const writeMeta = (rt: Runtime, c: OperationContext) => ({ updatedAt: rt.now(), updatedBy: c.principal.id });
export const writeHandler =
  (rt: Runtime, s: S.EntitySchema, upsert: boolean) => async (i: RecordData, a: Access, c: OperationContext) => {
    const { requestId, ...row } = i;
    const req = S.string(requestId);
    const p = await parseWrite(s, row);
    const hit = s.legacyKey ? await resolveWriteTarget(rt, a, s, p.fields, p.id) : undefined;
    const plan = await relationPlan(rt, a, s, p, hit?.id);
    const snap = await readByIds(rt.graph, a.scope, writeIds(p, plan), a.signal);
    const { changes, value } = prepare(s, p, snap, writeMeta(rt, c), upsert, hit?.id, hit?.cur, plan);
    return changes.length ? apply(rt.graph, a, req, changes, value) : { outcome: "committed" as const, value };
  };
export const writeBatch = (rt: Runtime, s: S.EntitySchema) => async (i: RecordData, a: Access, c: OperationContext) => {
  const rows = await Promise.all(
    batchEntries(i).map(async (row) => {
      const p = await parseWrite(s, row);
      const plan = await relationPlan(rt, a, s, p);
      return { p, plan };
    }),
  );
  const meta = writeMeta(rt, c);
  return commitBatch(
    rt.graph,
    a,
    i,
    rows.flatMap(({ p, plan }) => writeIds(p, plan)),
    (snap) => rows.map(({ p, plan }) => remember(snap, prepare(s, p, snap, meta, true, undefined, undefined, plan))),
  );
};
