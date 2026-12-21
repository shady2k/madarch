import type * as F from "@madarch/contract-fill";
import type { Operations, RunPrincipal } from "@madarch/contract-operations";
import type { AnyProducer, KindCatalog } from "./plan.ts";
type Meta = {
  keyEdge?: { relationType: string; optional?: boolean };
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
};
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const idOf = (r: unknown) =>
  isRec(r) && isRec(r["entity"]) && typeof r["entity"]["id"] === "string" ? r["entity"]["id"] : undefined;
const needsOwner = (sc: Meta, oid?: string) => Boolean(sc.keyEdge && !sc.keyEdge.optional && !oid);
const okRel = (sc: Meta | undefined, rel: string, side: "out" | "in") =>
  Boolean(sc && sc.keyEdge?.relationType !== rel && sc.relations?.[side]?.includes(rel));
const metaOf = (t: WriteTracker, tag: "e" | "r", i: F.FillEntityIntent | F.FillRelationIntent) => ({
  requestId: `${t.reqPrefix}:${tag}:${String(t.seq++)}`,
  evidence: i.evidence,
  validFrom: i.validFrom,
  verifiedAt: i.evidence.verifiedAt,
  commitSha: i.evidence.commitSha,
  producerId: t.producer.id,
  fillMode: t.producer.mode,
});
export const makeTracker = (producer: AnyProducer, reqPrefix: string, init: readonly F.FillProblem[]) => ({
  producer,
  reqPrefix,
  problems: [...init],
  skippedKinds: new Set<string>(),
  seenMsgs: new Set<string>(),
  seq: 0,
  hasUnknown: false,
  cancelled: false,
  stopped: false,
  nodesWritten: 0,
  edgesWritten: 0,
});
export type WriteTracker = ReturnType<typeof makeTracker>;
export const note = (t: WriteTracker, message: string, key = message): void => {
  if (t.seenMsgs.has(key)) return;
  t.seenMsgs.add(key);
  t.problems.push({ producerId: t.producer.id, message });
};
const invOpt = (s: RunState, op: string, input: Record<string, unknown>) =>
  s.ops.invoke(op, input, s.signal).catch((e: unknown) => {
    if (e instanceof Error && e.message === "Operation not found") return undefined;
    throw e;
  });
async function loadSchema(s: RunState, pfx: string): Promise<Meta | undefined> {
  if (s.schemas.has(pfx)) return s.schemas.get(pfx);
  const raw = await invOpt(s, `${pfx}.schema`, {});
  const m = raw === undefined ? undefined : isRec(raw) ? (raw as Meta) : {};
  if (m) s.schemas.set(pfx, m);
  return m;
}
const readPfx = (s: RunState, k?: string, w?: Row) => {
  const p = k && w ? s.catalog.writable.get(k) : undefined;
  return p && s.catalog.readable.has(p) ? p : undefined;
};
const ownerOf = (s: RunState, o?: F.FillOwnerRef) =>
  o ? resolveRef(s, o.ref, o.kind, o.where) : Promise.resolve(undefined);
async function resolveRef(
  s: RunState,
  ref: string,
  k?: string,
  w?: Row,
  o?: F.FillOwnerRef,
): Promise<string | undefined> {
  if (s.refToId.has(ref)) return s.refToId.get(ref);
  const pfx = readPfx(s, k, w);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (!pfx || !sc) return undefined;
  const oid = await ownerOf(s, o);
  if (needsOwner(sc, oid)) return undefined;
  const id = idOf(await invOpt(s, `${pfx}.resolve`, oid ? { ...w, ownerId: oid } : { ...w }));
  if (id) s.refToId.set(ref, id);
  return id;
}
function receiptChange(receipt: Row, value?: Row) {
  if (value) return value["unchanged"] !== true;
  const flag = receipt["unchanged"];
  return typeof flag === "boolean" ? !flag : undefined;
}
function parseRes(raw: unknown) {
  const val = isRec(raw) && isRec(raw["value"]) ? raw["value"] : undefined;
  const receipt = isRec(raw) ? raw : {};
  const out = receipt["outcome"];
  return {
    outcome: (out === "committed" || out === "rolled_back" ? out : "unknown") as F.FillOutcome,
    writtenId: val ? idOf(val) : undefined,
    changed: receiptChange(receipt, val),
  };
}
const recOut = (t: WriteTracker, { outcome, changed }: ReturnType<typeof parseRes>) => {
  if (outcome === "committed" && changed !== undefined) return changed;
  if (outcome === "rolled_back") t.cancelled = true;
  else {
    t.hasUnknown = true;
    note(t, "Write change count could not be confirmed");
  }
  t.stopped = true;
  return false;
};
async function entityTarget(s: RunState, t: WriteTracker, kind: string) {
  const pfx = s.catalog.writable.get(kind);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (pfx && sc) return { pfx, sc };
  t.skippedKinds.add(kind);
  note(t, `Entity plugin ${pfx ? "unreadable" : "unavailable"} for kind: ${kind}`, `kind:${kind}`);
  return undefined;
}
export async function applyEntity(s: RunState, t: WriteTracker, item: F.FillEntityIntent): Promise<void> {
  const tgt = await entityTarget(s, t, item.entityKind);
  if (!tgt) return;
  const oid = item.ownerRef ? await resolveRef(s, item.ownerRef, item.ownerKind, item.ownerWhere) : undefined;
  if (needsOwner(tgt.sc, oid)) {
    note(t, `Missing owner for ${item.entityKind}`, `owner:${item.entityKind}`);
    return;
  }
  const own = oid ? { ownerId: oid, ownerEvidence: item.evidence } : {};
  const body = { ...item.fields, ...own, ...metaOf(t, "e", item) };
  const res = parseRes(await s.ops.invoke(`${tgt.pfx}.upsert`, body, s.signal));
  if (res.writtenId) s.refToId.set(item.ref, res.writtenId);
  if (recOut(t, res)) t.nodesWritten += 1;
}
async function pickLink(s: RunState, i: F.FillRelationIntent) {
  const out = [i.fromKind, "out"] as const;
  const sides = [out, [i.toKind, "in"]] as const;
  for (const [k, side] of sides) {
    const pfx = s.catalog.linkable.get(k);
    if (pfx && okRel(await loadSchema(s, pfx), i.relationType, side)) return pfx;
  }
  return undefined;
}
export async function applyRelation(s: RunState, t: WriteTracker, item: F.FillRelationIntent): Promise<void> {
  const fromId = await resolveRef(s, item.fromRef, item.fromKind, item.fromWhere, item.fromOwner);
  const toId = await resolveRef(s, item.toRef, item.toKind, item.toWhere, item.toOwner);
  if (!fromId || !toId) {
    if (t.producer.mode === "agent") note(t, "Unresolved agent relation endpoint");
    return;
  }
  const pfx = await pickLink(s, item);
  if (!pfx) {
    note(t, `No plugin accepts relation ${item.relationType}`, `rel:${item.relationType}`);
    return;
  }
  const noteF = item.note === undefined ? {} : { note: item.note };
  const body = { relationType: item.relationType, fromId, toId, ...noteF, ...metaOf(t, "r", item) };
  const res = parseRes(await s.ops.invoke(`${pfx}.relation.link`, body, s.signal));
  if (recOut(t, res)) t.edgesWritten += 1;
}
