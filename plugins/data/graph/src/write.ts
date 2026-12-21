import type {
  ApplyOutcome,
  Change,
  Graph,
  GraphStorage,
  GraphTransaction,
  Justification,
  Scope,
} from "@madarch/contract-graph";
export type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
type Guard = NonNullable<Parameters<Graph["apply"]>[4]>;
type Value = ApplyOutcome["value"];
const nodeId = (id: string) => `node:${id}`;
const bad = (msg: string) => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
const text = (x: unknown): x is string => typeof x === "string" && Boolean(x);
const obj = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const date = (x: unknown): x is string => text(x) && Number.isFinite(Date.parse(x));
const deleting = (g?: Guard) => (g && "entityType" in g ? g : undefined);
const deny = (conflict?: ApplyOutcome["conflict"]): ApplyOutcome => ({
  outcome: "rolled_back",
  ...(conflict && { conflict }),
});
const epoch = "1970-01-01T00:00:00.000Z";
function canonical(v: unknown): string {
  if (!v || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => canonical(x ?? null)).join(",")}]`;
  const o = obj(v);
  const keys = Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}
function parse({ kind, value }: Change) {
  const { id, fact, validFrom, revokedAt } = obj(value);
  if (!text(id)) throw bad("Invalid justification");
  if (kind === "node" || kind === "edge")
    return { action: "upsert", id: `${kind}:${id}`, fact: { kind, value }, validFrom: epoch };
  return support(kind, id, Object.keys(obj(value)).length, fact, validFrom, revokedAt);
}
function support(action: string, id: string, n: number, fact: unknown, start: unknown, end: unknown) {
  if (action === "revoke" && n === 2 && date(end)) return { action, id, revokedAt: end };
  if (action === "support" && n === 3 && fact !== undefined && date(start))
    return { action, id, fact, validFrom: start };
  throw bad("Invalid justification");
}
type Action = ReturnType<typeof parse>;
function change(prior: Justification | undefined, c: Action): Justification {
  if (c.action === "support" && prior) throw bad("Support already exists");
  if (c.validFrom !== undefined) return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  if (!prior || prior.revokedAt || Date.parse(c.revokedAt) < Date.parse(prior.validFrom))
    throw bad("Invalid retraction");
  return { ...prior, revokedAt: c.revokedAt };
}
export function checkScope({ graphId, subject, revision }: Scope) {
  if (!(graphId && subject && revision)) throw bad("Invalid graph scope");
}
export const isVisible = (r: Justification, at: number) =>
  Date.parse(r.validFrom) <= at && (r.revokedAt === undefined || Date.parse(r.revokedAt) > at);
const factOf = (r?: Justification) => r?.fact as Fact;
const body = (r?: Justification) => factOf(r)?.value;
const target = (g: Guard, v: Record<string, unknown>) =>
  "entityType" in g ? v.entityType === g.entityType && v.id === g.id : g.observedVersion === g.expectedVersion;
function matches(g: Guard, r: Justification, at: number) {
  const v = body(r);
  if (r.revokedAt || !isVisible(r, at) || factOf(r)?.kind !== "node" || v?.version !== g.expectedVersion) return false;
  return target(g, v);
}
function intent(g: Guard, cs: Action[], actor: string) {
  const [c, ...rest] = cs;
  if (c && (deleting(g) || rest.length || c.action !== "upsert" || c.id !== nodeId(g.id)))
    throw bad("Invalid conditional graph change");
  return "entityType" in g
    ? ["delete", actor, g.entityType, g.id, g.expectedVersion]
    : [actor, g.id, g.expectedVersion, g.patch];
}
function keys(c: Action | Justification) {
  const f = c.fact as Fact,
    v = f?.value ?? {};
  return f?.kind === "edge" && v.active !== false ? [c.id, ...[v.fromId, v.toId].filter(text).map(nodeId)] : [c.id];
}
function batch(cs: Action[], prior: readonly Justification[]) {
  const all = new Map(prior.map((r) => [r.id, r]));
  const changed = new Map<string, Justification>();
  for (const c of cs) changed.set(c.id, change(changed.get(c.id) ?? all.get(c.id), c));
  const rows = [...changed.values()];
  const dead = new Set([...prior, ...rows].filter((r) => r.revokedAt && r.id.startsWith("node:")).map((r) => r.id));
  return rows.some((r) => !r.revokedAt && keys(r).some((k) => dead.has(k))) ? undefined : rows;
}
function topic(k: unknown, revoked: boolean, exists: boolean) {
  if (k === "node") return revoked ? "entity.deleted" : exists ? "entity.updated" : "entity.created";
  if (k === "edge") return revoked ? "relation.deleted" : "relation.created";
  return revoked ? "graph.revoked" : "graph.supported";
}
function buildEvents(sc: Scope, req: string, prior: readonly Justification[], rows: readonly Justification[]) {
  const live = new Set(prior.filter((r) => !r.revokedAt).map((r) => r.id));
  const occurredAt = new Date().toISOString();
  const base = { workspaceId: sc.graphId, actor: sc.subject, occurredAt };
  return rows.map((row, i) => ({ ...base, id: `${req}:${String(i)}`, ...eventOf(row, live.has(row.id)) }));
}
function eventOf({ id, fact, revokedAt }: Justification, live: boolean) {
  const { kind, value } = obj(fact);
  const { id: entity, entityType, type, title, name, version } = obj(value);
  const et = [entityType, type].find(text);
  const entityId = [entity, id].find(text) ?? id;
  const raw = { id, kind: [kind].find(text), entityType: et, version, revokedAt };
  const payload = Object.fromEntries(Object.entries(raw).filter(([, x]) => x !== undefined));
  return {
    topic: topic(kind, Boolean(revokedAt), live),
    entityId,
    ...(et && { entityType: et }),
    summary: [title, name].find(text) ?? entityId,
    payload,
  };
}
const committed = (value?: Value) => value && { outcome: "committed" as const, value };
function replay(prior: string, key: string, g?: Guard) {
  if (deleting(g)) return prior === key ? undefined : deny();
  const saved = g ? (JSON.parse(prior) as { intent: string; value?: Value }) : { intent: prior };
  if (saved.intent !== key) throw bad("request conflict");
  return committed(saved.value);
}
async function plan(tx: GraphTransaction, cs: Action[], prior: readonly Justification[], g?: Guard) {
  const r = prior[0],
    at = Date.now();
  if (!g) return batch(cs, prior) ?? deny();
  if (!r || !matches(g, r, at)) return deny("version");
  if (!deleting(g)) return cs.map((c) => change(r, c));
  const revokedAt = new Date(at).toISOString();
  if ((await tx.hasLiveEdges?.(g.id, revokedAt)) !== false) return deny("relations");
  return [{ ...r, revokedAt }];
}
function updateValue(g: Guard | undefined, rows: readonly Justification[], previous?: Justification): Value {
  if (!g || deleting(g)) return undefined;
  return rows.length ? { entity: body(rows[0]) } : { entity: body(previous), unchanged: true };
}
export function write(st: GraphStorage): Graph["apply"] {
  return async (sc, id, raw, sig, g) => {
    checkScope(sc);
    if (!id) throw bad("Invalid graph request");
    if (sig.aborted) return deny();
    const cs = raw.map(parse),
      key = canonical(g ? intent(g, cs, sc.subject) : cs);
    const saved: { result?: ApplyOutcome | undefined } = {};
    const result = await st.transaction(sc, sig, async (tx) => {
      const prev = await tx.receipt(id);
      saved.result = prev === undefined ? await apply(tx) : replay(prev, key, g);
    });
    async function apply(tx: GraphTransaction) {
      const ids = g ? [nodeId(g.id)] : [...new Set(cs.flatMap(keys))];
      const prior = ids.length ? await tx.getByIds(ids) : [];
      const rows = await plan(tx, cs, prior, g);
      if ("outcome" in rows) return rows;
      sig.throwIfAborted();
      if (rows.length) await tx.upsert(rows);
      const value = updateValue(g, rows, prior[0]);
      await tx.record(id, value ? canonical({ intent: key, value }) : key, buildEvents(sc, id, prior, rows));
      return committed(value);
    }
    return result.outcome === "committed" ? (saved.result ?? result) : result;
  };
}
