import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { AnyProducer, KindCatalog } from "./plan.ts";
type Meta = {
  keyEdge?: { relationType: string; optional?: boolean };
  relations?: { out?: readonly string[]; in?: readonly string[] };
};
export type RunState = {
  ops: Operations;
  catalog: KindCatalog;
  refToId: Map<string, string>;
  schemas: Map<string, Meta>;
  signal: AbortSignal;
};
export type WriteTracker = {
  producer: AnyProducer;
  reqPrefix: string;
  problems: F.FillProblem[];
  skippedKinds: Set<string>;
  seenMsgs: Set<string>;
  seq: number;
  hasUnknown: boolean;
  cancelled: boolean;
  stopped: boolean;
  nodesWritten: number;
  edgesWritten: number;
};
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isHidden = (e: unknown) => e instanceof Error && e.message === "Operation not found";
const idOf = (r: unknown) =>
  isRec(r) && isRec(r["entity"]) && typeof r["entity"]["id"] === "string" ? r["entity"]["id"] : undefined;
const needsOwner = (sc: Meta, oid?: string) => Boolean(sc.keyEdge && !sc.keyEdge.optional && !oid);
const okRel = (sc: Meta | undefined, rel: string, side: "out" | "in") =>
  Boolean(sc && sc.keyEdge?.relationType !== rel && sc.relations?.[side]?.includes(rel));
const provOf = (i: F.FillEntityIntent | F.FillRelationIntent, p: AnyProducer) => {
  const e = i.evidence;
  return {
    evidence: e,
    validFrom: i.validFrom,
    verifiedAt: e.verifiedAt,
    commitSha: e.commitSha,
    producerId: p.id,
    fillMode: p.mode,
  };
};
export const note = (t: WriteTracker, message: string, key = message): void => {
  if (!t.seenMsgs.has(key)) {
    t.seenMsgs.add(key);
    t.problems.push({ producerId: t.producer.id, message });
  }
};
const skipKind = (t: WriteTracker, k: string, r = "unavailable") => {
  t.skippedKinds.add(k);
  note(t, `Entity plugin ${r} for kind: ${k}`, `kind:${k}`);
};
const invOpt = async (s: RunState, op: string, input: Record<string, unknown>) =>
  s.ops.invoke(op, input, s.signal).catch((e: unknown) => {
    if (isHidden(e)) return undefined;
    throw e;
  });
async function loadSchema(s: RunState, pfx: string): Promise<Meta | undefined> {
  if (s.schemas.has(pfx)) return s.schemas.get(pfx);
  const raw = await invOpt(s, `${pfx}.schema`, {});
  const m = raw === undefined ? undefined : isRec(raw) ? (raw as Meta) : {};
  if (m) s.schemas.set(pfx, m);
  return m;
}
const readPfx = (s: RunState, k?: string, w?: Readonly<Record<string, unknown>>) => {
  const p = k && w ? s.catalog.writable.get(k) : undefined;
  return p && s.catalog.readable.has(p) ? p : undefined;
};
const ownerOf = (s: RunState, o?: F.FillOwnerRef) =>
  o ? resolveRef(s, o.ref, o.kind, o.where) : Promise.resolve(undefined);
async function resolveRef(
  s: RunState,
  ref: string,
  kind?: string,
  where?: Readonly<Record<string, unknown>>,
  owner?: F.FillOwnerRef,
): Promise<string | undefined> {
  if (s.refToId.has(ref)) return s.refToId.get(ref);
  const pfx = readPfx(s, kind, where);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (!pfx || !sc) return undefined;
  const oid = await ownerOf(s, owner);
  if (needsOwner(sc, oid)) return undefined;
  const id = idOf(await invOpt(s, `${pfx}.resolve`, oid ? { ...where, ownerId: oid } : { ...where }));
  if (id) s.refToId.set(ref, id);
  return id;
}
const normOut = (v: unknown): F.FillOutcome => (v === "committed" || v === "rolled_back" ? v : "unknown");
function parseRes(raw: unknown) {
  const val = isRec(raw) && isRec(raw["value"]) ? raw["value"] : undefined;
  const id = val ? idOf(val) : undefined;
  return {
    outcome: normOut(isRec(raw) ? raw["outcome"] : undefined),
    ...(id ? { writtenId: id } : {}),
    unchanged: val?.["unchanged"] === true,
  };
}
const recOut = (t: WriteTracker, o: F.FillOutcome) => {
  if (o === "committed") return true;
  if (o === "unknown") t.hasUnknown = true;
  else t.cancelled = true;
  return ((t.stopped = true), false);
};
export const makeTracker = (
  producer: AnyProducer,
  reqPrefix: string,
  init: readonly F.FillProblem[],
): WriteTracker => ({
  producer,
  reqPrefix,
  problems: [...init],
  skippedKinds: new Set(),
  seenMsgs: new Set(),
  seq: 0,
  hasUnknown: false,
  cancelled: false,
  stopped: false,
  nodesWritten: 0,
  edgesWritten: 0,
});
const entTarget = async (s: RunState, t: WriteTracker, k: string) => {
  const pfx = s.catalog.writable.get(k);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (!pfx || !sc) {
    skipKind(t, k, pfx ? "unreadable" : "unavailable");
    return undefined;
  }
  return { pfx, sc };
};
const entBody = (t: WriteTracker, i: F.FillEntityIntent, oid?: string) => {
  const own = oid ? { ownerId: oid, ownerEvidence: i.evidence } : {};
  return { ...i.fields, requestId: `${t.reqPrefix}:e:${String(t.seq++)}`, ...own, ...provOf(i, t.producer) };
};
export async function applyEntity(s: RunState, t: WriteTracker, item: F.FillEntityIntent): Promise<void> {
  const tgt = await entTarget(s, t, item.entityKind);
  if (!tgt) return;
  const oid = item.ownerRef ? await resolveRef(s, item.ownerRef, item.ownerKind, item.ownerWhere) : undefined;
  if (needsOwner(tgt.sc, oid)) {
    note(t, `Missing owner for ${item.entityKind}`, `owner:${item.entityKind}`);
    return;
  }
  const res = parseRes(await s.ops.invoke(`${tgt.pfx}.upsert`, entBody(t, item, oid), s.signal));
  if (!recOut(t, res.outcome)) return;
  if (res.writtenId) s.refToId.set(item.ref, res.writtenId);
  if (!res.unchanged) t.nodesWritten += 1;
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
export async function applyRelation(s: RunState, t: WriteTracker, item: F.FillRelationIntent): Promise<void> {
  const [fromId, toId] = [
    await resolveRef(s, item.fromRef, item.fromKind, item.fromWhere, item.fromOwner),
    await resolveRef(s, item.toRef, item.toKind, item.toWhere, item.toOwner),
  ];
  if (!fromId || !toId) {
    if (t.producer.mode === "agent") note(t, "Unresolved agent relation endpoint");
    return;
  }
  const pfx = await pickLink(s, item);
  if (!pfx) {
    note(t, `No plugin accepts relation ${item.relationType}`, `rel:${item.relationType}`);
    return;
  }
  const req = `${t.reqPrefix}:r:${String(t.seq++)}`;
  const n = item.note === undefined ? {} : { note: item.note };
  const body = { requestId: req, relationType: item.relationType, fromId, toId, ...n, ...provOf(item, t.producer) };
  const res = parseRes(await s.ops.invoke(`${pfx}.relation.link`, body, s.signal));
  if (recOut(t, res.outcome) && !res.unchanged) t.edgesWritten += 1;
}
