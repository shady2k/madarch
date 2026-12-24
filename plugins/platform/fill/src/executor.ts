import type * as F from "@madarch/contract-fill";
import type { Operations, RunPrincipal } from "@madarch/contract-operations";
import { noteProblem as note, recordWriteOutcome, type WriteTracker } from "@madarch/fill-plan";
import type { KindCatalog } from "./plan.ts";
export { makeTracker, noteProblem as note, type WriteTracker } from "@madarch/fill-plan";
type Meta = {
  keyEdge?: { relationType: string; target?: string; optional?: boolean };
  relations?: { out?: readonly string[]; in?: readonly string[] };
};
type Row = Readonly<Record<string, unknown>>;
export type RunState = {
  ops: Operations;
  catalog: KindCatalog;
  refToId: Map<string, string>;
  schemas: Map<string, Meta>;
  signal: AbortSignal;
  runPrincipal?: RunPrincipal | undefined;
  usage?: (usage: NonNullable<F.FillRunReport["usage"]>) => void;
  scopedInvoke?: Operations["invoke"] | undefined;
};
const isRec = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const idOf = (r: unknown) => (isRec(r) && isRec(r.entity) && typeof r.entity.id === "string" ? r.entity.id : undefined);
const needsOwner = (sc: Meta, oid?: string) => Boolean(sc.keyEdge && !sc.keyEdge.optional && !oid);
const okRel = (sc: Meta | undefined, rel: string, side: "out" | "in") =>
  Boolean(sc && sc.keyEdge?.relationType !== rel && sc.relations?.[side]?.includes(rel));
const metaOf = (
  t: WriteTracker,
  tag: "e" | "r",
  { evidence, validFrom }: F.FillEntityIntent | F.FillRelationIntent,
) => ({
  requestId: `${t.reqPrefix}:${tag}:${String(t.seq++)}`,
  evidence,
  validFrom,
  verifiedAt: evidence.verifiedAt,
  commitSha: evidence.commitSha,
  producerId: t.producer.id,
  fillMode: t.producer.mode,
});
const invOpt = (s: RunState, op: string, i: Row) =>
  s.ops.invoke(op, i, s.signal).catch((e: unknown) => {
    if (e instanceof Error && e.message === "Operation not found") return;
    throw e;
  });
export async function loadSchema(s: RunState, pfx: string): Promise<Meta | undefined> {
  if (s.schemas.has(pfx)) return s.schemas.get(pfx);
  const raw = await invOpt(s, `${pfx}.schema`, {});
  return raw === undefined ? undefined : (s.schemas.set(pfx, isRec(raw) ? (raw as Meta) : {}), s.schemas.get(pfx));
}
const readPfx = (s: RunState, k?: string, w?: Row) =>
  k && w && s.catalog.readable.has(s.catalog.writable.get(k) ?? "") ? s.catalog.writable.get(k) : undefined;
const ownerOf = (s: RunState, o?: F.FillOwnerRef) =>
  o ? resolveRef(s, o.ref, o.kind, o.where) : Promise.resolve(undefined);
async function resolveRef(s: RunState, ref: string, k?: string, w?: Row, o?: F.FillOwnerRef) {
  if (s.refToId.has(ref)) return s.refToId.get(ref);
  const pfx = readPfx(s, k, w);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (!pfx || !sc) return undefined;
  const oid = await ownerOf(s, o);
  if (needsOwner(sc, oid)) return undefined;
  const id = idOf(await invOpt(s, `${pfx}.resolve`, oid ? { ...w, ownerId: oid } : { ...w }));
  return (id && s.refToId.set(ref, id), id);
}
const changedOf = (rc: Row, v?: Row) =>
  v ? v.unchanged !== true : typeof rc.unchanged === "boolean" ? !rc.unchanged : undefined;
const parseRes = (raw: unknown) => {
  const [rc, val] = [isRec(raw) ? raw : {}, isRec(raw) && isRec(raw.value) ? raw.value : undefined];
  const o = rc["outcome"];
  return {
    outcome: (o === "committed" || o === "rolled_back" ? o : "unknown") as F.FillOutcome,
    writtenId: val ? idOf(val) : undefined,
    changed: changedOf(rc, val),
  };
};
const locOf = (ev: F.FillEvidence) => ({ path: ev.path, line: ev.lineStart });
async function entityTarget(s: RunState, t: WriteTracker, kind: string, ev: F.FillEvidence) {
  const pfx = s.catalog.writable.get(kind);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (pfx && sc) return { pfx, sc };
  t.skippedKinds.add(kind);
  note(t, `Entity plugin ${pfx ? "unreadable" : "unavailable"} for kind: ${kind}`, `kind:${kind}`, locOf(ev));
  return;
}
export async function applyEntity(s: RunState, t: WriteTracker, item: F.FillEntityIntent): Promise<void> {
  const tgt = await entityTarget(s, t, item.entityKind, item.evidence);
  if (!tgt) return;
  const oid = item.ownerRef ? await resolveRef(s, item.ownerRef, item.ownerKind, item.ownerWhere) : undefined;
  if (needsOwner(tgt.sc, oid)) {
    note(t, `Missing owner for ${item.entityKind}`, `owner:${item.entityKind}`, locOf(item.evidence));
    return;
  }
  const own = oid ? { ownerId: oid, ownerEvidence: item.evidence } : {};
  const payload = { ...item.fields, ...own, ...metaOf(t, "e", item) };
  const res = parseRes(await s.ops.invoke(`${tgt.pfx}.upsert`, payload, s.signal));
  if (res.writtenId) s.refToId.set(item.ref, res.writtenId);
  if (recordWriteOutcome(t, res.outcome, res.changed)) t.nodesWritten += 1;
}
async function pickLink(s: RunState, i: F.FillRelationIntent) {
  for (const [k, side] of [
    [i.fromKind, "out"],
    [i.toKind, "in"],
  ] as const) {
    const pfx = s.catalog.linkable.get(k);
    if (pfx && okRel(await loadSchema(s, pfx), i.relationType, side)) return pfx;
  }
  return undefined;
}
const missSide = (s: RunState, t: WriteTracker, id: string | undefined, side: string, kind: string) =>
  id ? [] : (!s.catalog.writable.has(kind) && t.skippedKinds.add(kind), [`${side}:${kind}`]);
const noteMissing = (s: RunState, t: WriteTracker, i: F.FillRelationIntent, fromId?: string, toId?: string) => {
  const miss = [...missSide(s, t, fromId, "from", i.fromKind), ...missSide(s, t, toId, "to", i.toKind)].join(", ");
  const msg = `Skipped relation ${i.relationType} (${i.fromKind} -> ${i.toKind}): unresolved ${miss}`;
  note(t, msg, `rel-missing:${i.relationType}:${i.fromKind}:${i.toKind}:${miss}`, locOf(i.evidence));
};
export async function applyRelation(s: RunState, t: WriteTracker, item: F.FillRelationIntent): Promise<void> {
  const fromId = await resolveRef(s, item.fromRef, item.fromKind, item.fromWhere, item.fromOwner);
  const toId = await resolveRef(s, item.toRef, item.toKind, item.toWhere, item.toOwner);
  if (!fromId || !toId) {
    noteMissing(s, t, item, fromId, toId);
    return;
  }
  const pfx = await pickLink(s, item);
  if (!pfx) {
    note(t, `No plugin accepts relation ${item.relationType}`, `rel:${item.relationType}`, locOf(item.evidence));
    return;
  }
  const noteObj = item.note === undefined ? {} : { note: item.note };
  const body = { relationType: item.relationType, fromId, toId, ...noteObj, ...metaOf(t, "r", item) };
  const res = parseRes(await s.ops.invoke(`${pfx}.relation.link`, body, s.signal));
  if (recordWriteOutcome(t, res.outcome, res.changed)) t.edgesWritten += 1;
}
