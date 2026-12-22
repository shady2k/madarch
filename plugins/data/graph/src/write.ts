import type * as G from "@madarch/contract-graph";
import { isVisible, orderedIntent, place } from "./placement.ts";
export type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
type Guard = Exclude<NonNullable<Parameters<G.Graph["apply"]>[4]>, { ordered: G.OrderedEdge }>;
const bad = (msg: string) => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
const text = (x: unknown): x is string => typeof x === "string" && Boolean(x);
const obj = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const date = (x: unknown): x is string => text(x) && Number.isFinite(Date.parse(x));
const rollback = { outcome: "rolled_back" } as const;
function canonical(v: unknown): string {
  if (!v || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => canonical(x ?? null)).join(",")}]`;
  const o = obj(v);
  const keys = Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}
type Action = G.SupportChange | (G.Justification & { action: "upsert" });
const keysAre = (v: object, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const supportKeys = (v: Record<string, unknown>) => v.fact !== undefined && keysAre(v, ["id", "fact", "validFrom"]);
const revokeDate = (v: Record<string, unknown>, at: unknown): at is string =>
  date(at) && keysAre(v, ["id", "revokedAt"]);
function parse({ kind: action, value }: G.Change): Action {
  const v = obj(value);
  const { id, fact, validFrom, revokedAt } = v;
  if (!text(id)) throw bad("Invalid justification");
  if (["node", "edge"].includes(action))
    return {
      action: "upsert",
      id: `${action}:${id}`,
      fact: { kind: action, value },
      validFrom: "1970-01-01T00:00:00.000Z",
    };
  if (action === "revoke" && revokeDate(v, revokedAt)) return { action, id, revokedAt };
  if (action === "support" && date(validFrom) && supportKeys(v)) return { action, id, fact, validFrom };
  throw bad("Invalid justification");
}
export function checkScope({ graphId, subject, revision }: G.Scope) {
  if (![graphId, subject, revision].every(Boolean)) throw bad("Invalid graph scope");
}
const body = (r?: G.Justification) => (r?.fact as Fact)?.value;
const intent = (g: Guard, actor: string) =>
  "patch" in g ? [actor, g.id, g.expectedVersion, g.patch] : ["delete", actor, g.entityType, g.id, g.expectedVersion];
function ids(cs: Action[], g?: Guard) {
  if (!g) return [...new Set(cs.flatMap((c) => [c.id, ...endpoints(c)]))];
  const [id, c] = [`node:${g.id}`, cs[0]] as const;
  if (c && !("patch" in g && cs.length === 1 && c.action === "upsert" && c.id === id))
    throw bad("Invalid conditional graph change");
  return [id];
}
function endpoints(row: Action | G.Justification) {
  const f = ("fact" in row ? row.fact : null) as Fact,
    v = f?.value;
  return f?.kind === "edge" && v && v.active !== false ? [v.fromId, v.toId].filter(text).map((id) => `node:${id}`) : [];
}
type EdgePolicy = (type: unknown, from: unknown, to: unknown) => boolean;
function batch(cs: Action[], prior: readonly G.Justification[], allows: EdgePolicy) {
  const state = new Map(prior.map((r) => [r.id, r]));
  const retired = (id: string) => id.startsWith("node:") && Boolean(state.get(id)?.revokedAt);
  for (const c of cs) {
    const row = state.get(c.id);
    if (c.action === "upsert" && retired(c.id)) return undefined;
    state.set(c.id, transition(c, row));
  }
  const rows = [...new Set(cs.map((c) => state.get(c.id)))].filter((r) => r !== undefined);
  return rows.some((r) => blocked(r, state, allows)) ? undefined : rows;
}
function blocked(r: G.Justification, state: ReadonlyMap<string, G.Justification>, allows: EdgePolicy) {
  const nodes = r.revokedAt ? [] : endpoints(r).map((id) => state.get(id));
  const [from, to] = nodes.map((n) => body(n)?.entityType);
  return nodes.length > 0 && (nodes.some((n) => n?.revokedAt) || !allows(body(r)?.relationType, from, to));
}
function transition(c: Action, row?: G.Justification): G.Justification {
  if (c.action === "support" && row) throw bad("Support already exists");
  if (c.action !== "revoke") return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  if (!row || row.revokedAt || Date.parse(c.revokedAt) < Date.parse(row.validFrom)) throw bad("Invalid retraction");
  return { ...row, revokedAt: c.revokedAt };
}
function topic(k: unknown, revoked: boolean, exists: boolean) {
  if (k === "node") return revoked ? "entity.deleted" : exists ? "entity.updated" : "entity.created";
  if (k === "edge") return revoked ? "relation.deleted" : "relation.created";
  return revoked ? "graph.revoked" : "graph.supported";
}
function events(
  sc: G.Scope,
  req: string,
  prior: readonly G.Justification[],
  rows: readonly G.Justification[],
  action?: G.OrderedEdge["action"],
) {
  const live = new Set(prior.filter((r) => !r.revokedAt).map((r) => r.id));
  const base = { workspaceId: sc.graphId, actor: sc.subject, occurredAt: new Date().toISOString() };
  return rows.map((row, i) => {
    const { id, revokedAt } = row,
      { kind, value } = obj(row.fact),
      v = obj(value);
    const entityType = [v.entityType, v.type].find(text),
      entityId = [v.id, id].find(text) ?? id;
    const name =
        action === "move" ? "relation.updated" : topic(kind, Boolean(revokedAt) || action === "unlink", live.has(id)),
      summary = [v.title, v.name].find(text) ?? entityId;
    const payload = { id, kind: [kind].find(text), entityType, version: v.version, revokedAt };
    const fields = Object.fromEntries(Object.entries(payload).filter(([, x]) => x !== undefined));
    const entry = { ...base, id: `${req}:${String(i)}`, topic: name, entityId, summary, payload: fields };
    return entityType ? { ...entry, entityType } : entry;
  });
}
function current(r: G.Justification | undefined, at: number) {
  const f = r?.fact as Fact;
  return r && !r.revokedAt && isVisible(r, at) && f?.kind === "node" ? f.value : undefined;
}
async function guard(tx: G.GraphTransaction, g: Guard, row: G.Justification | undefined, cs: Action[]) {
  const at = Date.now(),
    v = current(row, at);
  if (!v || v.version !== g.expectedVersion) return "version" as const;
  if ("patch" in g) return g.observedVersion === g.expectedVersion ? undefined : ("version" as const);
  if (![v.entityType === g.entityType, v.id === g.id].every(Boolean)) return "version" as const;
  const revokedAt = new Date(at).toISOString();
  if ((await tx.hasLiveEdges?.(g.id, revokedAt)) !== false) return "relations" as const;
  cs.push({ action: "revoke", id: `node:${g.id}`, revokedAt });
  return undefined;
}
function split(c: Parameters<G.Graph["apply"]>[4], raw: readonly G.Change[]) {
  if (!c || !("ordered" in c)) return [undefined, c] as const;
  if (raw.length) throw bad("Invalid ordered graph change");
  return [c.ordered, undefined] as const;
}
async function prepare(tx: G.GraphTransaction, cs: Action[], keys: string[], g?: Guard) {
  const prior = keys.length ? await tx.getByIds(keys) : [];
  return { prior, conflict: g && (await guard(tx, g, prior[0], cs)) };
}
export const write =
  (st: G.GraphStorage, allows: EdgePolicy = () => true): G.Graph["apply"] =>
  async (sc, id, raw, sig, condition) => {
    checkScope(sc);
    if (!id) throw bad("Invalid graph request");
    if (sig.aborted) return rollback;
    const [o, g] = split(condition, raw);
    const cs = raw.map(parse),
      key = requestKey(sc.subject, cs, o, g);
    const updating = Boolean(g && "patch" in g),
      withValue = updating || Boolean(o);
    let decision: G.ApplyOutcome | undefined;
    const out = await st.transaction(sc, sig, async (tx) => {
      const prev = await tx.receipt(id);
      const ranked = await place(tx, o, sc.subject, prev !== undefined);
      if (ranked?.conflict) return void (decision = { ...rollback, conflict: ranked.conflict });
      if (prev !== undefined) return void (decision = replay(prev, key, withValue, Boolean(condition)));
      const delta = changes(cs, ranked);
      const { prior, conflict } = await prepare(tx, delta, relatedKeys(o, delta, g), g);
      if (conflict) return void (decision = { ...rollback, conflict });
      const rows = batch(delta, prior, allows);
      if (!rows) return void (decision = rollback);
      sig.throwIfAborted();
      if (rows.length) await tx.upsert(rows);
      const value = resultValue(ranked, updating, rows, prior[0]);
      await tx.record(id, encode(key, value), events(sc, id, prior, rows, o?.action));
      decision = committed(value);
    });
    return out.outcome === "committed" ? (decision ?? out) : out;
  };
type Ranked = Awaited<ReturnType<typeof place>>;
const changes = (cs: Action[], r: Ranked) => r?.changes?.map(parse) ?? cs;
const relatedKeys = (o: G.OrderedEdge | undefined, cs: Action[], g?: Guard) => (o ? cs.flatMap(endpoints) : ids(cs, g));
const requestKey = (actor: string, cs: Action[], o?: G.OrderedEdge, g?: Guard) =>
  canonical(o ? orderedIntent(o, actor) : g ? intent(g, actor) : cs);
const resultValue = (r: Ranked, updating: boolean, rows: G.Justification[], prior?: G.Justification) =>
  r?.value ?? (updating ? { entity: body(rows[0] ?? prior), ...(!rows.length && { unchanged: true }) } : undefined);
const encode = (intent: string, value: G.ApplyOutcome["value"]) => (value ? canonical({ intent, value }) : intent);
const committed = (value?: G.ApplyOutcome["value"]) => value && { outcome: "committed" as const, value };
function replay(prev: string, key: string, updating: boolean, guarded: boolean) {
  const saved = updating
    ? (JSON.parse(prev) as { intent: string; value?: G.ApplyOutcome["value"] })
    : { intent: prev, value: undefined };
  if (saved.intent === key) return committed(saved.value);
  if (guarded && !updating) return rollback;
  throw bad("request conflict");
}
