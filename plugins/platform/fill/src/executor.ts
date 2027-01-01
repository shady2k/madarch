import { requiresAiProducer } from "@madarch/contract-fill";
import type * as F from "@madarch/contract-fill";
import type { EntityDependencies, Operations, RunPrincipal } from "@madarch/contract-operations";
import { fillRefKey, noteProblem as note, recordWriteOutcome, type WriteTracker } from "@madarch/fill-plan";
import { findFillEntity } from "./find-entity.ts";
import type { KindCatalog } from "./plan.ts";
export { makeTracker, noteProblem as note, type WriteTracker } from "@madarch/fill-plan";
type Meta = {
  key?: readonly string[];
  dag?: EntityDependencies;
  unscopedKey?: boolean;
  keyEdge?: {
    side?: "from" | "to";
    relationType: string;
    target?: string;
    optional?: boolean;
    requiredForFill?: boolean;
  };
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
  prepareStatement?: (
    input: StatementFact,
    label: string,
    binding?: Binding,
  ) => Promise<{ ref: string; writes: readonly Action[] }>;
  planned?: Planned[];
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
const idOf = (r: Row) => (isRec(r.entity) && typeof r.entity.id === "string" ? r.entity.id : undefined);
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
type Binding = { target: string; field: string; id: string };
type StatementFact = {
  requestId: string;
  text: string;
  sourceId: string;
  evidence: Omit<F.FillEvidence, "sourceId">;
  validFrom: string;
};
type FragmentPrecondition = { field: string; id: string; digest: string };
type Action = {
  type: string;
  action: string;
  input: Row;
  label?: string;
  binding?: Binding;
  fragments?: readonly FragmentPrecondition[];
};
type Planned = { action: Action; row?: Pending };
async function groundIntent(s: RunState, t: WriteTracker, item: F.FillIntent, binding?: Binding) {
  if (!s.prepareStatement || !s.planned) return undefined;
  const {
    evidence: { sourceId, ...evidence },
    validFrom,
    ...fact
  } = item;
  if (!sourceId) throw new Error("Missing source locator");
  const label = `proof-${String(t.seq++)}`;
  const proposal = await s.prepareStatement(
    { requestId: `${t.reqPrefix}:${label}`, text: JSON.stringify(fact), sourceId, evidence, validFrom },
    label,
    binding,
  );
  s.planned.push(...proposal.writes.map((action) => ({ action })));
  return proposal.ref;
}
async function invOpt(s: RunState, op: string, i: Row) {
  const pending = s.ops.invoke(op, i, s.signal);
  try {
    return await pending;
  } catch (e) {
    if (e instanceof Error && e.message === "Operation not found") return;
    throw e;
  }
}
export async function loadSchema(s: RunState, pfx: string): Promise<Meta | undefined> {
  if (s.schemas.has(pfx)) return s.schemas.get(pfx);
  const raw = await invOpt(s, "graph.types", { type: pfx });
  if (!isRec(raw) || !isRec(raw.schema)) return undefined;
  const schema = raw.schema as Meta;
  s.schemas.set(pfx, schema);
  return schema;
}
const readPfx = (s: RunState, k?: string, w?: Row) =>
  k && w && s.catalog.readable.has(s.catalog.writable.get(k) ?? "") ? s.catalog.writable.get(k) : undefined;
const ownerOf = (s: RunState, o?: F.FillOwnerRef) =>
  o ? resolveRef(s, o.ref, o.kind, o.where) : Promise.resolve(undefined);
const cacheRefKey = (ref: string, kind?: string) => (kind ? fillRefKey(kind, ref) : ref);
const cachedRef = (s: RunState, ref: string, key: string, kind?: string) =>
  (kind ? s.committedByKind.get(kind)?.get(ref) : undefined) ?? s.refToId.get(key);
const ownerKeyEdge = (schema?: Meta) => (schema?.unscopedKey ? undefined : schema?.keyEdge);
const needsOwnerToResolve = (sc: Meta, oid?: string) => !sc.unscopedKey && needsOwner(sc, oid);
async function resolveRef(s: RunState, ref: string, k?: string, w?: Row, o?: F.FillOwnerRef) {
  const cacheKey = cacheRefKey(ref, k);
  const cached = cachedRef(s, ref, cacheKey, k);
  if (cached) return cached;
  const pfx = readPfx(s, k, w);
  const sc = pfx ? await loadSchema(s, pfx) : undefined;
  if (!pfx || !sc || !w) return undefined;
  const oid = await ownerOf(s, o);
  if (needsOwnerToResolve(sc, oid)) return undefined;
  const id = await findFillEntity(s, pfx, w, ownerKeyEdge(sc), oid);
  return (id && s.refToId.set(cacheKey, id), id);
}
const changedOf = (rc: Row, v?: Row) =>
  v ? v.unchanged !== true : typeof rc.unchanged === "boolean" ? !rc.unchanged : undefined;
type WriteResult = { outcome: F.FillOutcome; writtenId: string | undefined; changed: boolean | undefined };
const parseRes = (raw: Row | undefined): WriteResult => {
  const rc = raw ?? {};
  const val = isRec(rc.value) ? rc.value : undefined;
  const o = rc["outcome"];
  return {
    outcome: o === "committed" || o === "rolled_back" ? o : "unknown",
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
function isGroundedField(fields: Row, block: { field: string; kind: string }) {
  const value = fields[block.field];
  return block.kind === "field" && typeof value === "string" && value.trim().length > 0;
}
function groundEntity(s: RunState, t: WriteTracker, item: F.FillEntityIntent, sc: Meta, label: string) {
  const field = sc.grounding?.blocks?.find((block) => isGroundedField(item.fields, block))?.field;
  if (!field || !sc.relations?.out?.includes("has-statement")) {
    throw new Error(`No grounded field supplied for ${item.entityKind}`);
  }
  return groundIntent(s, t, item, { target: label, field, id: field });
}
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
  return entityRow(s, t, item, tgt, oid, required);
}
async function entityRow(
  s: RunState,
  t: WriteTracker,
  item: F.FillEntityIntent,
  tgt: { pfx: string; sc: Meta },
  oid: string | undefined,
  required: Record<string, readonly string[]>,
) {
  const label = s.planned ? `entity-${String(t.seq++)}` : undefined;
  const statementId = label ? await groundEntity(s, t, item, tgt.sc, label) : undefined;
  const meta = metaOf(t, item, statementId);
  const relations = Object.keys(required).length ? { requiredRelations: required } : {};
  return {
    op: `${tgt.pfx}.upsert`,
    ...(label && { label }),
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
  label?: string;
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
function count(s: RunState, t: WriteTracker, row: Pending, result: WriteResult, links?: Pending[]) {
  const { writtenId, outcome, changed } = result;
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
    if (row) {
      const raw = await s.ops.invoke(op, { ...row.body, requestId }, s.signal);
      count(s, t, row, parseRes(isRec(raw) ? raw : undefined), links);
    }
    return;
  }
  const raw = await s.ops.invoke(`${op}-batch`, { requestId, items: rows.map((r) => r.body), progress }, s.signal);
  acceptChunk(s, t, rows, isRec(raw) ? raw : undefined, links);
}
function abortedCount(signal: AbortSignal, outcome: string, raw: Row | undefined, size: number) {
  const n = raw?.["changedCount"];
  return outcome === "committed" &&
    signal.aborted &&
    typeof n === "number" &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    n <= size
    ? n
    : undefined;
}
function batchResults(raw: Row | undefined, size: number) {
  const value = isRec(raw?.value) ? raw.value["entity"] : undefined;
  if (!Array.isArray(value) || value.length !== size) return;
  const rows = value.map((entry) => (isRec(entry) ? entry : undefined));
  return rows.every(
    (row): row is { id: string; changed: boolean } => typeof row?.id === "string" && typeof row.changed === "boolean",
  )
    ? rows
    : undefined;
}
function acceptChunk(s: RunState, t: WriteTracker, rows: Pending[], raw: Row | undefined, links?: Pending[]) {
  const { outcome } = parseRes(raw);
  const value = batchResults(raw, rows.length);
  if (outcome === "committed" && value) {
    value.forEach(({ id, changed }, idx) => {
      const row = rows[idx];
      if (row) count(s, t, row, { outcome, writtenId: id, changed }, links);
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
async function existingEntity(
  s: RunState,
  type: string,
  body: Row,
  keys: readonly string[],
  edge: Meta["keyEdge"],
): Promise<Row | undefined> {
  if (!keys.length || !keys.every((key) => body[key] !== undefined)) return;
  const ownerId = typeof body.ownerId === "string" ? body.ownerId : undefined;
  const lookup = Object.fromEntries(keys.map((key) => [key, body[key]]));
  const id = await findFillEntity(s, type, lookup, edge, ownerId);
  if (!id) return;
  const result = await s.ops.invoke("graph.show", { id, include: ["fields"] }, s.signal);
  const fields = isRec(result) && result.status === "found" ? result.fields : undefined;
  if (!isRec(fields)) {
    throw new Error(`Fill record disappeared during lookup for ${type}`);
  }
  return { ...fields, id };
}
async function fieldFragments(s: RunState, id: string, field: string) {
  const result = await s.ops.invoke("graph.text", { id, field }, s.signal);
  if (!isRec(result) || !Array.isArray(result.fragments))
    throw new Error(`Cannot read fragment preconditions for ${field}`);
  const fragments: FragmentPrecondition[] = [];
  for (const item of result.fragments) {
    const fragment = isRec(item) ? item : {};
    const { field: name, id: fragmentId, digest } = fragment;
    if (typeof name !== "string" || typeof fragmentId !== "string" || typeof digest !== "string") {
      throw new Error(`Invalid fragment precondition for ${field}`);
    }
    fragments.push({ field: name, id: fragmentId, digest });
  }
  return fragments;
}
const CREATE_ONLY_FIELDS = new Set(["ownerId", "ownerEvidence", "requiredRelations"]);
async function planEntity(s: RunState, type: string, row: Pending, label: string): Promise<Action> {
  const sc = await loadSchema(s, type);
  const keys = sc?.key ?? [];
  const entity = await existingEntity(s, type, row.body, keys, ownerKeyEdge(sc));
  if (typeof entity?.id !== "string") return { type, action: "create", label, input: row.body };
  const { version } = entity;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    throw new Error(`Invalid fill record version for ${type}`);
  }
  return planUpdate(s, type, row, label, sc, keys, entity.id, version);
}
async function planUpdate(
  s: RunState,
  type: string,
  row: Pending,
  label: string,
  sc: Meta | undefined,
  keys: readonly string[],
  id: string,
  version: number,
): Promise<Action> {
  const patch = Object.fromEntries(
    Object.entries(row.body).filter(([key]) => !keys.includes(key) && !CREATE_ONLY_FIELDS.has(key)),
  );
  const fields = (sc?.grounding?.blocks ?? []).filter(
    ({ kind, field }) => kind === "field" && Object.hasOwn(patch, field),
  );
  const fragments = (await Promise.all(fields.map(({ field }) => fieldFragments(s, id, field)))).flat();
  return { type, action: "update", label, input: { id, expectedVersion: version, patch }, fragments };
}
async function planRows(s: RunState, rows: Pending[], planned: Planned[]) {
  for (const row of rows) {
    const [type, ...suffix] = row.op.split(".");
    if (!type) throw new Error("Missing entity write type");
    const action =
      row.ref !== undefined
        ? await planEntity(s, type, row, row.label ?? `entity-${String(planned.length)}`)
        : { type, action: suffix.join("."), input: row.body };
    planned.push({ action, row });
    if (!row.label) continue;
    const ref = `@local:${row.label}:${type}`;
    recordCommittedEntity(s, row, ref);
    const link = makeStatementLink(row, ref);
    if (link) planned.push({ action: { type, action: "relation.link", input: link.body } });
  }
}
function committedResults(output: Row | undefined, size: number): ReadonlyArray<Row | undefined> | undefined {
  if (output?.outcome !== "committed" || !Array.isArray(output.results) || output.results.length !== size) return;
  return output.results.map((entry) => (isRec(entry) ? entry : undefined));
}
function rejectedWrite(t: WriteTracker, output: Row | undefined): never {
  const data = output ?? {};
  if (data.outcome !== "rolled_back") recordWriteOutcome(t, "unknown", undefined);
  throw new Error(`Fill graph write not committed: ${JSON.stringify(data.problems ?? data.outcome ?? null)}`);
}
function writeResult(result: Row | undefined): WriteResult {
  if (typeof result?.id !== "string") throw new Error("Missing fill write result identity");
  return { outcome: "committed", writtenId: result.id, changed: result.status !== "unchanged" };
}
const DEFAULT_GRAPH_WRITE_LIMIT = 100;
function readWritesMaxItems(schema: unknown): number | undefined {
  if (!isRec(schema) || !Array.isArray(schema.anyOf)) return undefined;
  for (const branch of schema.anyOf) {
    if (!isRec(branch) || !isRec(branch.properties)) continue;
    const writes = branch.properties.writes;
    if (
      isRec(writes) &&
      typeof writes.maxItems === "number" &&
      Number.isSafeInteger(writes.maxItems) &&
      writes.maxItems > 0
    ) {
      return writes.maxItems;
    }
  }
  return undefined;
}
export function graphWriteLimit(ops: Operations): number {
  return readWritesMaxItems(ops.describe("graph.write")?.inputSchema) ?? DEFAULT_GRAPH_WRITE_LIMIT;
}
export class GraphWriteLimitError extends Error {
  readonly code = "graph_write_limit_exceeded" as const;
  readonly size: number;
  readonly limit: number;
  readonly hint: string;
  constructor(size: number, limit: number) {
    const hint = `Split the batch into smaller chunks so expanded graph writes (including evidence statements and has-statement links) do not exceed ${String(limit)}.`;
    super(`Fill graph write batch exceeds limit: ${String(size)} > ${String(limit)} actions. ${hint}`);
    this.name = "GraphWriteLimitError";
    this.size = size;
    this.limit = limit;
    this.hint = hint;
  }
}
export function assertGraphWriteBudget(ops: Operations, planned: readonly Planned[]): void {
  const limit = graphWriteLimit(ops);
  if (planned.length > limit) throw new GraphWriteLimitError(planned.length, limit);
}
export async function commitPlans(s: RunState, t: WriteTracker, planned: Planned[], key = t.reqPrefix) {
  if (!planned.length) return;
  s.signal.throwIfAborted();
  assertGraphWriteBudget(s.ops, planned);
  const output = await s.ops.invoke("graph.write", { key, writes: planned.map(({ action }) => action) }, s.signal);
  const receipt = isRec(output) ? output : undefined;
  const results = committedResults(receipt, planned.length) ?? rejectedWrite(t, receipt);
  for (const [index, { row }] of planned.entries()) {
    if (row) count(s, t, row, writeResult(results[index]));
  }
}

// Keep deterministic progress and cancellation boundaries while sharing the
// writer's advertised batch limit and scoped commit path with AI fill.
async function flushGraphRows(s: RunState, t: WriteTracker, rows: Pending[], progress: Progress) {
  const limit = graphWriteLimit(s.ops);
  for (let offset = 0; offset < rows.length; offset += limit) {
    if (s.signal.aborted || t.stopped) return;
    const chunk = rows.slice(offset, offset + limit);
    const planned: Planned[] = [];
    await planRows(s, chunk, planned);
    const key = `${t.reqPrefix}:writes:${String(t.seq++)}`;
    await commitPlans(s, t, planned, key);
    progress.processed += chunk.length;
  }
}
async function flush(s: RunState, t: WriteTracker, rows: Pending[], progress: Progress) {
  if (s.planned) return planRows(s, rows, s.planned);
  if (!requiresAiProducer(t.producer)) return flushGraphRows(s, t, rows, progress);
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
