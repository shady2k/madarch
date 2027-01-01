import { operationActor, type OperationContext } from "@madarch/contract-operations";
import {
  apply,
  readByIds,
  readSnapshot,
  safeApply,
  type Access,
  type Node,
  type RecordData,
  type Runtime,
  type Snapshot,
} from "./graph.ts";
import { batchEntries, commitBatch, remember, type Prepared } from "./batch.ts";
import { edgeId, entityId, keyId, keyOwner, keyRelationAtId } from "./identity.ts";
import { effectiveIdPrefix, nextIdentifier, withIdentifierLock } from "./id-prefix.ts";
import { resolveWriteTarget } from "./legacy-key.ts";
import { planRequired, requiredChanges } from "./required-relations.ts";
import * as S from "./schema.ts";
import { assertHumanTitle } from "./title.ts";
type PreparedWrite = Prepared<{ entity: Node; unchanged: boolean }>;
type Meta = { updatedAt: string; updatedBy: string };
const keyEid = (s: S.EntitySchema, id: string, o?: string) =>
  !s.keyEdge || !o
    ? undefined
    : edgeId(s.keyEdge.relationType, ...(s.keyEdge.side === "from" ? ([id, o] as const) : ([o, id] as const)));
const legacyKeyEids = async (s: S.EntitySchema, id: string, o?: string) => {
  const edge = s.keyEdge;
  if (!edge?.legacyRelationTypes?.length || !o) return [];
  const pair = edge.side === "from" ? ([id, o] as const) : ([o, id] as const);
  return Promise.all(edge.legacyRelationTypes.map((rel) => edgeId(rel, ...pair)));
};
function splitRequiredRelations(s: S.EntitySchema, input: RecordData) {
  const { requiredRelations, ...rest } = input;
  if (s.relations.required) return { rest, required: S.record(requiredRelations ?? {}) };
  if (requiredRelations !== undefined) throw new Error("Unexpected requiredRelations");
  return { rest, required: undefined };
}
async function legacyIdsFor(s: S.EntitySchema, keys: readonly string[], ro?: string) {
  const legacyId = s.legacyUnscopedId && ro ? await entityId(s.prefix, [...keys, null]) : undefined;
  const legacyOwnerEdgeId = legacyId && ro ? await keyEid(s, legacyId, ro) : undefined;
  return { legacyId, legacyOwnerEdgeId };
}
async function parseWrite(s: S.EntitySchema, input: RecordData) {
  const { rest: inputFields, required } = splitRequiredRelations(s, input);
  const { ownerId, ownerEvidence, ...rest } = inputFields;
  const { fields: raw, prov } = S.splitProvenance(rest, s);
  const fields = S.validateFields(s, raw, false);
  assertHumanTitle(s, fields[s.titleField]);
  const ro = S.parseOwner(s, ownerId);
  if (!ro && s.keyEdge?.requiredForFill && prov["fillMode"] !== undefined) throw new Error("Fill requires an owner");
  const keys = s.key.map((k) => S.string(fields[k]));
  const id = await keyId(s, keys, ro);
  const { legacyId, legacyOwnerEdgeId } = await legacyIdsFor(s, keys, ro);
  return {
    legacyId,
    legacyOwnerEdgeId,
    ro,
    ownerEvidence,
    required,
    fields,
    prov,
    id,
    keyEdgeId: await keyEid(s, id, ro),
    legacyKeyEdgeIds: await legacyKeyEids(s, id, ro),
  };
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
const mkNode = (s: S.EntitySchema, p: PW, id: string, cand: RecordData, meta: Meta, cur?: Node): Node => {
  const merged: RecordData = { ...cur, ...cand };
  return {
    ...merged,
    ...meta,
    id,
    entityType: s.prefix,
    title: S.nextStoredTitle(s, merged, p.fields, cur),
    createdAt: cur?.["createdAt"] ?? meta.updatedAt,
    createdBy: cur ? (cur["createdBy"] ?? null) : meta.updatedBy,
    version: cur ? Number(cur["version"] ?? 0) + 1 : 1,
  };
};
const idsOf = ({ id, ro, keyEdgeId, legacyKeyEdgeIds, legacyId, legacyOwnerEdgeId }: PW) => [
  `node:${id}`,
  ...(legacyId ? [`node:${legacyId}`] : []),
  ...(legacyOwnerEdgeId ? [`edge:${legacyOwnerEdgeId}`] : []),
  ...(ro ? [`node:${ro}`] : []),
  ...(keyEdgeId ? [`edge:${keyEdgeId}`] : []),
  ...legacyKeyEdgeIds.map((eid) => `edge:${eid}`),
];
const sameNode = (s: S.EntitySchema, p: PW, cur: Node | undefined, cand: RecordData): cur is Node =>
  cur !== undefined && S.sameProps(cur, cand, [...Object.keys(s.fields), ...Object.keys(p.prov)]);
const hasActiveEdge = (snap: Snapshot, eid?: string): boolean => Boolean(eid && snap.edges.get(eid)?.active);
const legacyMatch = (legacy: Node, p: PW, snap: Snapshot): boolean =>
  legacy["reconciledOwnerId"] === p.ro && hasActiveEdge(snap, p.legacyOwnerEdgeId);
const legacyOwnedByOther = (legacy: Node, ro?: string): boolean =>
  typeof legacy["reconciledOwnerId"] === "string" && legacy["reconciledOwnerId"] !== ro;
function resolvedLegacyTarget(p: PW, snap: Snapshot): { id: string; cur: Node; keyEdgeId?: string } | undefined {
  const legacyId = p.legacyId;
  const legacy = legacyId && legacyId !== p.id ? snap.nodes.get(legacyId) : undefined;
  if (!legacy || !legacyId) return undefined;
  if (legacyMatch(legacy, p, snap))
    return { id: legacyId, cur: legacy, ...(p.legacyOwnerEdgeId ? { keyEdgeId: p.legacyOwnerEdgeId } : {}) };
  if (legacyOwnedByOther(legacy, p.ro)) return undefined;
  throw new Error(`Unscoped entity requires owner reconciliation: ${legacyId}`);
}
function checkedOwner(s: S.EntitySchema, p: PW, snap: Snapshot, cur?: Node) {
  if (cur && cur.entityType !== s.prefix) checkCur(s, cur, p.id, true);
  return s.keyEdge ? keyOwner(snap, s.keyEdge, p.ro) : undefined;
}
const retained = (upsert: boolean, cur: Node | undefined, agent: boolean) =>
  upsert && agent && cur?.["fillMode"] === "deterministic" ? cur : undefined;
const allowsUnchanged = (s: S.EntitySchema, upsert: boolean) => upsert || s.idempotentCreate === true;
const writeIds = (p: PW, plan?: Awaited<ReturnType<typeof planRequired>>) => [...idsOf(p), ...(plan?.ids ?? [])];
const relationPlan = (rt: Runtime, a: Access, s: S.EntitySchema, p: PW, id = p.id) =>
  p.required && planRequired(rt, a, s, p.required, id, p.ro);
function deactivateLegacyEdges(p: PW, snap: Snapshot, meta: Meta) {
  return p.legacyKeyEdgeIds.flatMap((eid) => {
    const prev = snap.edges.get(eid);
    if (!prev?.active) return [];
    return [
      {
        kind: "edge" as const,
        value: { ...prev, ...meta, active: false, version: Number(prev["version"] ?? 0) + 1 },
      },
    ];
  });
}
const isUnchanged = (
  s: S.EntitySchema,
  p: PW,
  cur: Node | undefined,
  cand: RecordData,
  edgeOk: boolean,
  hasExtraChanges: boolean,
): cur is Node => edgeOk && !hasExtraChanges && sameNode(s, p, cur, cand);
function effectiveTarget(p: PW, snap: Snapshot, id: string, cur: Node | undefined) {
  const hit = id === p.id ? resolvedLegacyTarget(p, snap) : undefined;
  if (!hit) return { targetId: id, targetCur: cur, effectiveP: p };
  const effectiveP: PW = hit.keyEdgeId ? { ...p, id: hit.id, keyEdgeId: hit.keyEdgeId } : p;
  return { targetId: hit.id, targetCur: hit.cur, effectiveP };
}
function prepare(
  s: S.EntitySchema,
  p: PW,
  snap: Snapshot,
  meta: Meta,
  upsert: boolean,
  id = p.id,
  cur = snap.nodes.get(id),
  plan?: Awaited<ReturnType<typeof planRequired>>,
): PreparedWrite {
  const { targetId, targetCur, effectiveP } = effectiveTarget(p, snap, id, cur);
  const owner = checkedOwner(s, effectiveP, snap, targetCur);
  const kept = retained(upsert, targetCur, effectiveP.prov["fillMode"] === "agent");
  if (kept) return { changes: [], item: { id: targetId, changed: false }, value: { entity: kept, unchanged: true } };
  const required = requiredChanges(plan, snap, targetId, owner, meta, effectiveP.prov);
  const legacyDeactivations = owner ? deactivateLegacyEdges(effectiveP, snap, meta) : [];
  const [links, cand] = [ownerLink(s, effectiveP, owner, meta), { ...effectiveP.fields, ...effectiveP.prov }];
  const ok = sameEdge(allowsUnchanged(s, upsert), snap, links[0], effectiveP.prov);
  if (isUnchanged(s, effectiveP, targetCur, cand, ok, Boolean(required.length || legacyDeactivations.length)))
    return { changes: [], item: { id: targetId, changed: false }, value: { entity: targetCur, unchanged: true } };
  checkCur(s, targetCur, targetId, upsert);
  const entity = mkNode(s, effectiveP, targetId, cand, meta, targetCur);
  S.checkStatusSnapshot(s, entity, targetCur);
  const changes = [{ kind: "node", value: entity }, ...(ok ? [] : links), ...legacyDeactivations, ...required];
  return { changes, item: { id: targetId, changed: true }, value: { entity, unchanged: false } };
}
const writeMeta = (rt: Runtime, c: OperationContext) => ({ updatedAt: rt.now(), updatedBy: operationActor(c) });
function storedIdentifier(node: Node | undefined): string | undefined {
  const value = node?.["identifier"];
  return typeof value === "string" && value.trim() ? value : undefined;
}
const missingIdentifier = (row: RecordData): boolean => {
  const value = row["identifier"];
  if (value === undefined || value === null) return true;
  return typeof value === "string" && !value.trim();
};
const identifierCandidates = (rows: Iterable<RecordData>): string[] =>
  Array.from(rows, (row) => row["identifier"]).filter((value) => typeof value === "string");
async function existingIdentifiers(rt: Runtime, a: Access, s: S.EntitySchema): Promise<string[]> {
  const pages = rt.maxPages ?? 200;
  const size = rt.pageSize ?? 200;
  const snap = await readSnapshot(rt.graph, a.scope, a.signal, pages, { nodeType: s.prefix, limit: size });
  return identifierCandidates([...snap.nodes.values()].filter((n) => n.entityType === s.prefix));
}
async function nextIdentifierFor(rt: Runtime, a: Access, s: S.EntitySchema, prefix: string): Promise<string> {
  return nextIdentifier(prefix, await existingIdentifiers(rt, a, s));
}
async function autoIdentifier(
  rt: Runtime,
  a: Access,
  s: S.EntitySchema,
  prefix: string | undefined,
  rawRow: RecordData,
  upsert: boolean,
): Promise<RecordData> {
  if (prefix === undefined) return rawRow;
  if (!missingIdentifier(rawRow)) return rawRow;
  if (upsert && !s.key.includes("identifier")) return rawRow;
  return { ...rawRow, identifier: await nextIdentifierFor(rt, a, s, prefix) };
}
type WriteHit = { readonly id: string; readonly cur?: Node | undefined };
const currentIdentifier = (p: PW, hit: WriteHit | undefined, snap: Snapshot): string | undefined => {
  const current = hit?.cur ?? snap.nodes.get(hit?.id ?? p.id);
  return storedIdentifier(current);
};
async function ensureWriteIdentifier(
  rt: Runtime,
  a: Access,
  s: S.EntitySchema,
  p: PW,
  prefix: string | undefined,
  hit: WriteHit | undefined,
  snap: Snapshot,
): Promise<PW> {
  if (prefix === undefined || !missingIdentifier(p.fields)) return p;
  const identifier = currentIdentifier(p, hit, snap) ?? (await nextIdentifierFor(rt, a, s, prefix));
  return { ...p, fields: { ...p.fields, identifier } };
}
const snapshotVersion = (node: Node | undefined) => (typeof node?.["version"] === "number" ? node["version"] : null);
function snapshotWriteCondition(
  s: S.EntitySchema,
  p: PW,
  hit: WriteHit | undefined,
  snap: Snapshot,
  changeCount: number,
) {
  if (!s.statusSnapshot || changeCount !== 1) return undefined;
  const targetId = hit ? hit.id : p.id;
  const version = snapshotVersion(hit?.cur ?? snap.nodes.get(targetId)) ?? 0;
  return { id: targetId, expectedVersion: version, observedVersion: version, patch: p.fields };
}
function applyPreparedWrite(
  rt: Runtime,
  a: Access,
  s: S.EntitySchema,
  req: string,
  p: PW,
  hit: WriteHit | undefined,
  snap: Snapshot,
  prepared: PreparedWrite,
) {
  const { changes, value } = prepared;
  if (!changes.length) return Promise.resolve({ outcome: "committed" as const, value });
  const condition = snapshotWriteCondition(s, p, hit, snap, changes.length);
  if (condition) return safeApply(rt.graph, a.scope, req, changes, a.signal, condition);
  return apply(rt.graph, a, req, changes, value);
}
export const writeHandler =
  (rt: Runtime, s: S.EntitySchema, upsert: boolean) => async (i: RecordData, a: Access, c: OperationContext) => {
    const { requestId, ...rawRow } = i;
    const req = S.string(requestId);
    const prefix = effectiveIdPrefix(s.idPrefix, s.prefix, c, rt.idPrefixes);
    const run = async () => {
      const row = await autoIdentifier(rt, a, s, prefix, rawRow, upsert);
      let p = await parseWrite(s, row);
      const hit = s.legacyKey ? await resolveWriteTarget(rt, a, s, p.fields, p.id) : undefined;
      const plan = await relationPlan(rt, a, s, p, hit?.id);
      const snap = await readByIds(rt.graph, a.scope, writeIds(p, plan), a.signal);
      p = await ensureWriteIdentifier(rt, a, s, p, prefix, hit, snap);
      c.journalTarget?.({ kind: "object", entityType: s.prefix, id: hit?.id ?? p.id });
      return applyPreparedWrite(
        rt,
        a,
        s,
        req,
        p,
        hit,
        snap,
        prepare(s, p, snap, writeMeta(rt, c), upsert, hit?.id, hit?.cur, plan),
      );
    };
    return !c.inEntityWriteTransaction && prefix !== undefined && missingIdentifier(rawRow)
      ? withIdentifierLock(rt.graph, c, s.prefix, run)
      : run();
  };
type BatchIds = { readonly prefix: string | undefined; readonly known: string[]; readonly generated: string[] };
type BatchRow = { readonly p: PW; readonly plan: Awaited<ReturnType<typeof relationPlan>>; readonly missing: boolean };
async function batchIds(
  rt: Runtime,
  a: Access,
  s: S.EntitySchema,
  prefix: string | undefined,
  entries: readonly RecordData[],
): Promise<BatchIds> {
  if (prefix === undefined) return { prefix, known: [], generated: [] };
  const needs = entries.some(missingIdentifier);
  const existing = needs ? await existingIdentifiers(rt, a, s) : [];
  const explicit = identifierCandidates(entries);
  return { prefix, known: [...existing, ...explicit], generated: [] };
}
function withAutoId(rawRow: RecordData, ids: BatchIds): RecordData {
  if (ids.prefix === undefined || !missingIdentifier(rawRow)) return rawRow;
  const identifier = nextIdentifier(ids.prefix, [...ids.known, ...ids.generated]);
  ids.generated.push(identifier);
  return { ...rawRow, identifier };
}
async function prepareBatchRow(
  rt: Runtime,
  a: Access,
  s: S.EntitySchema,
  rawRow: RecordData,
  ids: BatchIds,
): Promise<BatchRow> {
  const deferId = ids.prefix !== undefined && !s.key.includes("identifier");
  const row = deferId ? rawRow : withAutoId(rawRow, ids);
  const p = await parseWrite(s, row);
  const plan = await relationPlan(rt, a, s, p);
  return { p, plan, missing: ids.prefix !== undefined && missingIdentifier(p.fields) };
}
function withBatchIdentifier(p: PW, snap: Snapshot, prefix: string, ids: BatchIds): PW {
  const kept = storedIdentifier(snap.nodes.get(p.id));
  if (kept !== undefined) return { ...p, fields: { ...p.fields, identifier: kept } };
  const known = identifierCandidates(snap.nodes.values());
  const identifier = nextIdentifier(prefix, [...ids.known, ...ids.generated, ...known]);
  ids.generated.push(identifier);
  return { ...p, fields: { ...p.fields, identifier } };
}
function finishBatchRow(s: S.EntitySchema, snap: Snapshot, meta: Meta, row: BatchRow, ids: BatchIds): PreparedWrite {
  const next = row.missing && ids.prefix !== undefined ? withBatchIdentifier(row.p, snap, ids.prefix, ids) : row.p;
  return remember(snap, prepare(s, next, snap, meta, true, undefined, undefined, row.plan));
}
export const writeBatch = (rt: Runtime, s: S.EntitySchema) => async (i: RecordData, a: Access, c: OperationContext) => {
  const prefix = effectiveIdPrefix(s.idPrefix, s.prefix, c, rt.idPrefixes);
  const entries = batchEntries(i);
  const run = async () => {
    const ids = await batchIds(rt, a, s, prefix, entries);
    const rows = await Promise.all(entries.map((raw) => prepareBatchRow(rt, a, s, raw, ids)));
    const meta = writeMeta(rt, c);
    return commitBatch(
      rt.graph,
      a,
      i,
      rows.flatMap(({ p, plan }) => writeIds(p, plan)),
      (snap) => rows.map((row) => finishBatchRow(s, snap, meta, row, ids)),
    );
  };
  return prefix !== undefined && entries.some(missingIdentifier)
    ? withIdentifierLock(rt.graph, c, s.prefix, run)
    : run();
};
