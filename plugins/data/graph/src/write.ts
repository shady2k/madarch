import type * as G from "@madarch/contract-graph";
export type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
type Guard = NonNullable<Parameters<G.Graph["apply"]>[4]>;
type Value = G.ApplyOutcome["value"];
const nodeId = (id: string) => `node:${id}`;
const bad = (msg: string) => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
const text = (x: unknown): x is string => typeof x === "string" && Boolean(x);
const obj = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const date = (x: unknown): x is string => text(x) && Number.isFinite(Date.parse(x));
const deleting = (g?: Guard) => (g && "entityType" in g ? g : undefined);
const deny = (conflict?: G.ApplyOutcome["conflict"]): G.ApplyOutcome => ({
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
function parse({ kind, value }: G.Change): Action {
  const { id, fact, validFrom, revokedAt } = obj(value);
  if (!text(id)) throw bad("Invalid justification");
  if (kind === "node" || kind === "edge")
    return { action: "upsert", id: `${kind}:${id}`, fact: { kind, value }, validFrom: epoch };
  return support(kind, id, Object.keys(obj(value)).length, fact, validFrom, revokedAt);
}
function support(action: string, id: string, n: number, fact: unknown, start: unknown, end: unknown): G.SupportChange {
  if (action === "revoke" && n === 2 && date(end)) return { action, id, revokedAt: end };
  if (action === "support" && n === 3 && fact !== undefined && date(start))
    return { action, id, fact, validFrom: start };
  throw bad("Invalid justification");
}
type Action =
  | G.SupportChange
  | (Omit<Extract<G.SupportChange, { action: "support" }>, "action"> & { action: "upsert" });
function change(prior: G.Justification | undefined, c: Action): G.Justification {
  if (c.action === "support" && prior) throw bad("Support already exists");
  if (c.action !== "revoke") return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  if (!prior || prior.revokedAt || Date.parse(c.revokedAt) < Date.parse(prior.validFrom))
    throw bad("Invalid retraction");
  return { ...prior, revokedAt: c.revokedAt };
}
export function checkScope({ graphId, subject, revision }: G.Scope) {
  if (!(graphId && subject && revision)) throw bad("Invalid graph scope");
}
export const isVisible = (r: G.Justification, at: number) =>
  Date.parse(r.validFrom) <= at && (r.revokedAt === undefined || Date.parse(r.revokedAt) > at);
const body = (r?: G.Justification) => (r?.fact as Fact)?.value;
const update = (g?: Guard) => (g && "patch" in g ? g : undefined);
function intent(g: Guard, cs: Action[], actor: string) {
  const u = update(g),
    c = cs[0];
  if (c && !(u && cs.length === 1 && c.action === "upsert" && c.id === nodeId(g.id)))
    throw bad("Invalid conditional graph change");
  return "entityType" in g
    ? ["delete", actor, g.entityType, g.id, g.expectedVersion]
    : [actor, g.id, g.expectedVersion, g.patch];
}
function keys(row: Action | G.Justification) {
  const { id } = row;
  const fact = "fact" in row ? row.fact : null;
  const f = fact as Fact;
  if (f?.kind !== "edge" || !f.value || f.value.active === false) return [id];
  return [id, ...[f.value.fromId, f.value.toId].filter(text).map(nodeId)];
}
function batch(cs: Action[], prior: readonly G.Justification[]) {
  const index = new Map(prior.map((r) => [r.id, r]));
  for (const c of cs) {
    const row = index.get(c.id);
    if (c.action === "upsert" && tombstone(row)) return undefined;
    index.set(c.id, change(row, c));
  }
  const rows = [...new Set(cs.map((c) => index.get(c.id)))].filter((r) => r !== undefined);
  return rows.some((r) => !r.revokedAt && keys(r).some((k) => tombstone(index.get(k)))) ? undefined : rows;
}
const tombstone = (r?: G.Justification) => r?.id.startsWith("node:") && r.revokedAt;
function topic(k: unknown, revoked: boolean, exists: boolean) {
  if (k === "node") return revoked ? "entity.deleted" : exists ? "entity.updated" : "entity.created";
  if (k === "edge") return revoked ? "relation.deleted" : "relation.created";
  return revoked ? "graph.revoked" : "graph.supported";
}
function buildEvents(sc: G.Scope, req: string, prior: readonly G.Justification[], rows: readonly G.Justification[]) {
  const live = new Set(prior.filter((r) => !r.revokedAt).map((r) => r.id));
  const occurredAt = new Date().toISOString();
  const base = { workspaceId: sc.graphId, actor: sc.subject, occurredAt };
  return rows.map((row, i) => ({ ...base, id: `${req}:${String(i)}`, ...eventOf(row, live.has(row.id)) }));
}
function eventOf({ id, fact, revokedAt }: G.Justification, live: boolean) {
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
function replay(prev: string, key: string, g?: Guard) {
  const saved = update(g)
    ? (JSON.parse(prev) as { intent: string; value?: Value })
    : { intent: prev, value: undefined };
  if (saved.intent !== key) {
    if (deleting(g)) return deny();
    throw bad("request conflict");
  }
  return committed(saved.value);
}
function matches(g: Guard, r: G.Justification, at: number) {
  const f = r.fact as Fact;
  if (r.revokedAt || !isVisible(r, at) || f?.kind !== "node" || f.value?.version !== g.expectedVersion) return false;
  return targetMatches(g, f.value);
}
const targetMatches = (g: Guard, v: Record<string, unknown>) =>
  "entityType" in g ? v.entityType === g.entityType && v.id === g.id : g.observedVersion === g.expectedVersion;
const touched = (cs: Action[], g?: Guard) => (g ? [nodeId(g.id)] : [...new Set(cs.flatMap(keys))]);
const receiptValue = (g: Guard | undefined, rows: readonly G.Justification[], prior?: G.Justification): Value =>
  update(g) ? { entity: body(rows[0] ?? prior), ...(!rows.length && { unchanged: true }) } : undefined;
async function prepare(tx: G.GraphTransaction, cs: Action[], prior: readonly G.Justification[], g?: Guard) {
  if (!g) return cs;
  const r = prior[0],
    at = Date.now();
  if (!r || !matches(g, r, at)) return deny("version");
  if ("patch" in g) return cs;
  const revokedAt = new Date(at).toISOString();
  return (await tx.hasLiveEdges?.(g.id, revokedAt)) === false
    ? [{ action: "revoke" as const, id: r.id, revokedAt }]
    : deny("relations");
}
export const write =
  (st: G.GraphStorage): G.Graph["apply"] =>
  async (sc, id, raw, sig, g) => {
    checkScope(sc);
    if (!id) throw bad("Invalid graph request");
    if (sig.aborted) return deny();
    const cs = raw.map(parse),
      key = canonical(g ? intent(g, cs, sc.subject) : cs);
    const saved: { result?: G.ApplyOutcome | undefined } = {};
    const result = await st.transaction(sc, sig, async (tx) => {
      const prev = await tx.receipt(id);
      saved.result = prev === undefined ? await apply(tx) : replay(prev, key, g);
    });
    async function apply(tx: G.GraphTransaction) {
      const ids = touched(cs, g);
      const prior = ids.length ? await tx.getByIds(ids) : [];
      const actions = await prepare(tx, cs, prior, g);
      if ("outcome" in actions) return actions;
      const rows = batch(actions, prior);
      if (!rows) return deny();
      sig.throwIfAborted();
      if (rows.length) await tx.upsert(rows);
      const value = receiptValue(g, rows, prior[0]);
      await tx.record(id, value ? canonical({ intent: key, value }) : key, buildEvents(sc, id, prior, rows));
      return committed(value);
    }
    return result.outcome === "committed" ? (saved.result ?? result) : result;
  };
