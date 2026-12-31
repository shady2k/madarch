import { requiresAiProducer } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { EntityDependencies, Operations, RunPrincipal } from "@madarch/contract-operations";
import { fillRefKey, noteProblem as note, recordWriteOutcome, type WriteTracker } from "@madarch/fill-plan";
import type { KindCatalog } from "./plan.ts";
export { makeTracker, noteProblem as note, type WriteTracker } from "@madarch/fill-plan";
type Meta = {
  dag?: EntityDependencies;
  unscopedKey?: boolean;
  keyEdge?: { relationType: string; target?: string; optional?: boolean; requiredForFill?: boolean };
  relations?: { out?: readonly string[]; in?: readonly string[] };
  grounding?: { blocks?: readonly { field: string; kind: string; required?: boolean }[] };
};
type Row = Readonly<Record<string, unknown>>;
export type RunState = {
  ops: Operations;
  catalog: KindCatalog;
  refToId: Map<string, string>;
  committedByKind: Map<string, Map<string, string>>;
  schemas: Map<string, Meta>;
  signal: AbortSignal;
  runPrincipal?: RunPrincipal | undefined;
  usage?: ((usage: NonNullable<F.FillRunReport["usage"]>) => void) | undefined;
  scopedInvoke?: Operations["invoke"] | undefined;
  ground?: (input: {
    requestId: string;
    text: string;
    sourceId: string;
    evidence: Readonly<Record<string, unknown>>;
    validFrom: string;
    fragmentField?: string;
    fragmentId?: string;
    fragmentDigest?: string;
  }) => Promise<string>;
};
const canBatch = (s: RunState, op: string) => {
  const name = `${op}-batch`;
  const principal = s.runPrincipal;
  return (
    s.catalog.names.has(name) &&
    (!principal || (principal.allowedOperations.includes(name) && principal.writeOperations.includes(name)))
  );
};
const isRec = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const idOf = (r: unknown) => (isRec(r) && isRec(r.entity) && typeof r.entity.id === "string" ? r.entity.id : undefined);
const needsOwner = (sc: Meta, oid?: string) =>
  Boolean(sc.keyEdge && (!sc.keyEdge.optional || sc.keyEdge.requiredForFill) && !oid);
const okRel = (sc: Meta | undefined, rel: string, side: "out" | "in") =>
  Boolean(sc && sc.keyEdge?.relationType !== rel && sc.relations?.[side]?.includes(rel));
const metaOf = (
  t: WriteTracker,
  { evidence, validFrom }: F.FillEntityIntent | F.FillRelationIntent,
  statementId?: string,
) => ({
  evidence: statementId ?? evidence,
  validFrom,
  verifiedAt: evidence.verifiedAt,
  commitSha: evidence.commitSha,
  producerId: t.producer.id,
  fillMode: requiresAiProducer(t.producer) ? "agent" : "deterministic",
});
function normalizeFragmentText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .trim();
}
async function fragmentAnchorFor(
  sc: Meta | undefined,
  fields: Row,
): Promise<{ fragmentField?: string; fragmentId?: string; fragmentDigest?: string }> {
  const block = sc?.grounding?.blocks?.find((b) => {
    const val = fields[b.field];
    return b.kind === "field" && typeof val === "string" && val.trim().length > 0;
  });
  if (!block) return {};
  const text = normalizeFragmentText(fields[block.field] as string);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { fragmentField: block.field, fragmentId: block.field, fragmentDigest: digest };
}
async function groundIntent(
  s: RunState,
  t: WriteTracker,
  item: F.FillEntityIntent | F.FillRelationIntent,
  anchor?: { fragmentField?: string; fragmentId?: string; fragmentDigest?: string },
) {
  if (!s.ground) return undefined;
  const {
    evidence: { sourceId, ...evidence },
    validFrom,
    ...fact
  } = item;
  if (!sourceId) throw new Error("Missing source locator");
  const requestId = `${t.reqPrefix}:statement:${String(t.seq++)}`;
  return s.ground({ requestId, text: JSON.stringify(fact), sourceId, evidence, validFrom, ...anchor });
}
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
const cacheRefKey = (ref: string, kind?: string) => (kind ? fillRefKey(kind, ref) : ref);
const cachedRef = (s: RunState, ref: string, key: string, kind?: string) =>
  (kind ? s.committedByKind.get(kind)?.get(ref) : undefined) ?? s.refToId.get(key);
const needsOwnerToResolve = (sc: Meta, oid?: string) => !sc.unscopedKey && needsOwner(sc, oid);
async function resolveRef(s: RunState, ref: string, k?: string, w?: Row, o?: F.FillOwnerRef) {
  const cacheKey = cacheRefKey(ref, k);
  const cached = cachedRef(s, ref, cacheKey, k);
  if (cached) return cached;
  const pfx = readPfx(s, k, w);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (!pfx || !sc) return undefined;
  const oid = await ownerOf(s, o);
  if (needsOwnerToResolve(sc, oid)) return undefined;
  const id = idOf(await invOpt(s, `${pfx}.resolve`, oid ? { ...w, ownerId: oid } : { ...w }));
  return (id && s.refToId.set(cacheKey, id), id);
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
async function resolveDepIds(
  s: RunState,
  dep: NonNullable<Meta["dag"]>["dependencies"][number],
  item: F.FillEntityIntent,
) {
  const refs = item.requiredRelations?.[dep.relationType];
  if (!refs?.length) return undefined;
  const ids = await Promise.all(refs.map((ref) => ownerOf(s, ref)));
  return ids.some((id) => id === undefined) ? undefined : ids.filter((id): id is string => id !== undefined);
}
async function resolveRequiredRelations(s: RunState, sc: Meta, item: F.FillEntityIntent) {
  const resolved: Record<string, readonly string[]> = Object.create(null) as Record<string, readonly string[]>;
  for (const dep of sc.dag?.dependencies ?? []) {
    if (!dep.relationType || dep.relationType === sc.keyEdge?.relationType) continue;
    const ids = await resolveDepIds(s, dep, item);
    if (!ids) return null;
    resolved[dep.relationType] = ids;
  }
  return resolved;
}
const ownerField = (oid: string | undefined, statementId: string | undefined, evidence: F.FillEvidence) =>
  oid ? { ownerId: oid, ownerEvidence: statementId ?? evidence } : {};
const canLinkStatement = (tgt: { pfx: string; sc: Meta }, statementId: string | undefined): statementId is string =>
  Boolean(statementId && tgt.pfx !== "statement" && tgt.sc.relations?.out?.includes("has-statement"));
async function prepareEntity(s: RunState, t: WriteTracker, item: F.FillEntityIntent) {
  const tgt = await entityTarget(s, t, item.entityKind, item.evidence);
  if (!tgt) return;
  const oid = item.ownerRef ? await resolveRef(s, item.ownerRef, item.ownerKind, item.ownerWhere) : undefined;
  if (needsOwner(tgt.sc, oid)) {
    note(t, `Missing owner for ${item.entityKind}`, `owner:${item.entityKind}`, locOf(item.evidence));
    return;
  }
  const required = await resolveRequiredRelations(s, tgt.sc, item);
  if (!required) {
    note(t, `Unresolved required relations for ${item.entityKind}`, `parents:${item.entityKind}`, locOf(item.evidence));
    return;
  }
  const statementId = await groundIntent(s, t, item, await fragmentAnchorFor(tgt.sc, item.fields));
  const meta = metaOf(t, item, statementId);
  const relations = Object.keys(required).length ? { requiredRelations: required } : {};
  return {
    op: `${tgt.pfx}.upsert`,
    ref: item.ref,
    kind: item.entityKind,
    body: { ...item.fields, ...ownerField(oid, statementId, item.evidence), ...relations, ...meta },
    ...(canLinkStatement(tgt, statementId) ? { linkStatement: { pfx: tgt.pfx, statementId, meta } } : {}),
  };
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
async function prepareRelation(s: RunState, t: WriteTracker, item: F.FillRelationIntent) {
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
  const statementId = await groundIntent(s, t, item);
  const noteObj = item.note === undefined ? {} : { note: item.note };
  const body = { relationType: item.relationType, fromId, toId, ...noteObj, ...metaOf(t, item, statementId) };
  return { op: `${pfx}.relation.link`, body };
}

type Pending = {
  op: string;
  body: Row;
  ref?: string;
  kind?: string;
  linkStatement?: { pfx: string; statementId: string; meta: Row };
};
type Progress = { runId: string; producerId: string; processed: number; total: number };
const CHUNK = 200;
const makeStatementLink = (row: Pending, writtenId: string): Pending | undefined =>
  row.linkStatement
    ? {
        op: `${row.linkStatement.pfx}.relation.link`,
        body: {
          relationType: "has-statement",
          fromId: writtenId,
          toId: row.linkStatement.statementId,
          ...row.linkStatement.meta,
        },
      }
    : undefined;
function recordCommittedEntity(s: RunState, row: Pending, writtenId: string, links?: Pending[]) {
  if (!row.ref || !row.kind) return;
  s.refToId.set(row.ref, writtenId);
  const committed = s.committedByKind.get(row.kind) ?? new Map<string, string>();
  committed.set(row.ref, writtenId);
  s.committedByKind.set(row.kind, committed);
  const link = links ? makeStatementLink(row, writtenId) : undefined;
  if (link) links?.push(link);
}
function count(s: RunState, t: WriteTracker, row: Pending, raw: unknown, links?: Pending[]) {
  const { writtenId, outcome, changed } = parseRes(raw);
  if (outcome === "committed" && writtenId) recordCommittedEntity(s, row, writtenId, links);
  if (recordWriteOutcome(t, outcome, changed)) {
    if (row.ref !== undefined) t.nodesWritten++;
    else t.edgesWritten++;
  }
}
async function write(s: RunState, t: WriteTracker, op: string, rows: Pending[], progress: Progress, links?: Pending[]) {
  const requestId = `${t.reqPrefix}:chunk:${String(t.seq++)}:${op}`;
  if (!canBatch(s, op)) {
    const row = rows[0];
    if (row) count(s, t, row, await s.ops.invoke(op, { ...row.body, requestId }, s.signal), links);
    return;
  }
  const raw = await s.ops.invoke(`${op}-batch`, { requestId, items: rows.map((r) => r.body), progress }, s.signal);
  const value = isRec(raw) && isRec(raw.value) ? raw.value["entity"] : undefined;
  acceptChunk(s, t, rows, raw, value, links);
}
const isResult = (v: unknown): v is { id: string; changed: boolean } =>
  isRec(v) && typeof v["id"] === "string" && typeof v["changed"] === "boolean";
const isResults = (v: unknown, size: number): v is { id: string; changed: boolean }[] =>
  Array.isArray(v) && v.length === size && v.every(isResult);
function abortedCount(signal: AbortSignal, outcome: string, raw: unknown, size: number) {
  const n = isRec(raw) ? raw["changedCount"] : undefined;
  return outcome === "committed" &&
    signal.aborted &&
    typeof n === "number" &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    n <= size
    ? n
    : undefined;
}
function acceptChunk(s: RunState, t: WriteTracker, rows: Pending[], raw: unknown, value: unknown, links?: Pending[]) {
  const { outcome } = parseRes(raw);
  if (outcome === "committed" && isResults(value, rows.length)) {
    value.forEach(({ id, changed }, idx) => {
      const row = rows[idx];
      if (row) count(s, t, row, { outcome, value: { entity: { id }, unchanged: !changed } }, links);
    });
    return;
  }
  const n = abortedCount(s.signal, outcome, raw, rows.length);
  if (n !== undefined) {
    if (rows[0]?.ref !== undefined) t.nodesWritten += n;
    else t.edgesWritten += n;
    return;
  }
  if (!s.signal.aborted && outcome === "rolled_back") throw new Error("Fill chunk rolled back");
  recordWriteOutcome(t, outcome, undefined);
}

const groupByOp = (rows: readonly Pending[]) => {
  const groups = new Map<string, Pending[]>();
  for (const row of rows) {
    const g = groups.get(row.op);
    if (g) g.push(row);
    else groups.set(row.op, [row]);
  }
  return groups;
};
async function flushGroup(
  s: RunState,
  t: WriteTracker,
  op: string,
  group: Pending[],
  progress: Progress,
  links: Pending[],
) {
  const size = canBatch(s, op) ? CHUNK : 1;
  for (let start = 0; start < group.length; start += size) {
    if (s.signal.aborted || t.stopped) return;
    const items = group.slice(start, start + size);
    progress.processed += items.length;
    await write(s, t, op, items, { ...progress }, links);
  }
}
async function flush(s: RunState, t: WriteTracker, rows: Pending[], progress: Progress) {
  const statementLinks: Pending[] = [];
  for (const [op, group] of groupByOp(rows)) await flushGroup(s, t, op, group, progress, statementLinks);
  if (statementLinks.length && !s.signal.aborted && !t.stopped) {
    progress.total += statementLinks.length;
    await flush(s, t, statementLinks, progress);
  }
}

async function wave<T>(
  s: RunState,
  t: WriteTracker,
  items: readonly T[],
  progress: Progress,
  prepare: (s: RunState, t: WriteTracker, i: T) => Promise<Pending | undefined>,
) {
  const rows: Pending[] = [];
  for (const item of items) {
    if (s.signal.aborted || t.stopped) return;
    const row = await prepare(s, t, item);
    if (row) rows.push(row);
    else progress.processed++;
  }
  await flush(s, t, rows, progress);
}
export async function executeIntents(
  s: RunState,
  t: WriteTracker,
  runId: string,
  entities: F.FillEntityIntent[],
  relations: F.FillRelationIntent[],
) {
  const progress = { runId, total: entities.length + relations.length, processed: 0, producerId: t.producer.id };
  let pending = entities;
  while (pending.length && !t.stopped && !s.signal.aborted) {
    const refs = new Set(pending.map((e) => e.ref));
    const typedRefs = new Set(pending.map((e) => fillRefKey(e.entityKind, e.ref)));
    const ready = pending.filter(
      (e) =>
        (!e.ownerRef || !(e.ownerKind ? typedRefs.has(fillRefKey(e.ownerKind, e.ownerRef)) : refs.has(e.ownerRef))) &&
        !Object.values(e.requiredRelations ?? {}).some((parents) =>
          parents.some((parent) => typedRefs.has(fillRefKey(parent.kind, parent.ref))),
        ),
    );
    if (!ready.length) throw new Error("Cyclic fill entity parent references");
    await wave(s, t, ready, progress, prepareEntity);
    const done = new Set(ready);
    pending = pending.filter((e) => !done.has(e));
  }
  await wave(s, t, relations, progress, prepareRelation);
  if (s.signal.aborted) [t.cancelled, t.stopped] = [true, true];
}
