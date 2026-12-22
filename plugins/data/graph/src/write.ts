import type * as G from "@madarch/contract-graph";
import { place } from "./placement.ts";
export type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
type Guard = Exclude<NonNullable<Parameters<G.Graph["apply"]>[4]>, { ordered: G.OrderedEdge }>;
type Value = G.ApplyOutcome["value"];
const nodeId = (id: string) => `node:${id}`;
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
export const isVisible = (r: G.Justification, at: number) =>
  Date.parse(r.validFrom) <= at && (r.revokedAt === undefined || Date.parse(r.revokedAt) > at);
const body = (r?: G.Justification) => (r?.fact as Fact)?.value;
const intent = (g: Guard, actor: string) =>
  "patch" in g ? [actor, g.id, g.expectedVersion, g.patch] : ["delete", actor, g.entityType, g.id, g.expectedVersion];
function ids(cs: Action[], g?: Guard) {
  if (!g) return [...new Set(cs.flatMap((c) => [c.id, ...endpoints(c)]))];
  const id = nodeId(g.id),
    c = cs[0];
  if (c && !("patch" in g && cs.length === 1 && c.action === "upsert" && c.id === id))
    throw bad("Invalid conditional graph change");
  return [id];
}
function endpoints(row: Action | G.Justification) {
  const f = ("fact" in row ? row.fact : null) as Fact;
  const v = f?.value;
  return f?.kind === "edge" && v && v.active !== false ? [v.fromId, v.toId].filter(text).map(nodeId) : [];
}
function batch(cs: Action[], prior: readonly G.Justification[]) {
  const state = new Map(prior.map((r) => [r.id, r]));
  const retired = (id: string) => id.startsWith("node:") && Boolean(state.get(id)?.revokedAt);
  for (const c of cs) {
    const row = state.get(c.id);
    if (c.action === "upsert" && retired(c.id)) return undefined;
    state.set(c.id, transition(c, row));
  }
  const rows = [...new Set(cs.map((c) => state.get(c.id)))].filter((r) => r !== undefined);
  return rows.some((r) => !r.revokedAt && endpoints(r).some(retired)) ? undefined : rows;
}
function transition(c: Action, row?: G.Justification): G.Justification {
  if (c.action === "support" && row) throw bad("Support already exists");
  if (c.action !== "revoke") return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  if (!row || row.revokedAt || Date.parse(c.revokedAt) < Date.parse(row.validFrom)) throw bad("Invalid retraction");
  return { ...row, revokedAt: c.revokedAt };
}
function topic(k: unknown, revoked: boolean, exists: boolean) {
  if (k === "node") return revoked ? "entity.deleted" : exists ? "entity.updated" : "entity.created";
  if (k === "edge") return revoked ? "relation.deleted" : exists ? "relation.updated" : "relation.created";
  return revoked ? "graph.revoked" : "graph.supported";
}
function events(sc: G.Scope, req: string, prior: readonly G.Justification[], rows: readonly G.Justification[]) {
  const live = new Set(prior.filter((r) => !r.revokedAt).map((r) => r.id));
  const base = { workspaceId: sc.graphId, actor: sc.subject, occurredAt: new Date().toISOString() };
  return rows.map((row, i) => {
    const { id, revokedAt } = row,
      { kind, value } = obj(row.fact),
      v = obj(value);
    const entityType = [v.entityType, v.type].find(text),
      entityId = [v.id, id].find(text) ?? id;
    const name = topic(kind, Boolean(revokedAt), live.has(id)),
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
  if (!v || v.version !== g.expectedVersion) return "version";
  if ("patch" in g) return g.observedVersion === g.expectedVersion ? undefined : "version";
  if (![v.entityType === g.entityType, v.id === g.id].every(Boolean)) return "version";
  const revokedAt = new Date(at).toISOString();
  if ((await tx.hasLiveEdges?.(g.id, revokedAt)) !== false) return "relations";
  cs.push({ action: "revoke", id: nodeId(g.id), revokedAt });
  return undefined;
}
export const write =
  (st: G.GraphStorage): G.Graph["apply"] =>
  async (sc, id, raw, sig, condition) => {
    const o = condition && "ordered" in condition ? condition.ordered : undefined;
    const g = condition && "ordered" in condition ? undefined : condition;
    checkScope(sc);
    if (!id) throw bad("Invalid graph request");
    if (sig.aborted) return rollback;
    if (o && raw.length) throw bad("Invalid ordered graph change");
    const cs = raw.map(parse),
      keys = ids(cs, g),
      key = canonical(
        o
          ? [
              "ordered",
              sc.subject,
              o.action,
              o.id,
              o.fromId,
              o.toId,
              o.relationType,
              o.placement,
              o.expectedVersion,
              o.metadata,
            ]
          : g
            ? intent(g, sc.subject)
            : cs,
      );
    const updating = Boolean(g && "patch" in g);
    let decision: G.ApplyOutcome | undefined;
    const out = await st.transaction(sc, sig, async (tx) => {
      const prev = await tx.receipt(id);
      if (o) return void (decision = await ordered(tx, sc, id, key, sig, o, prev));
      if (prev !== undefined) return void (decision = replay(prev, key, updating, Boolean(g)));
      const prior = keys.length ? await tx.getByIds(keys) : [];
      const conflict = g && (await guard(tx, g, prior[0], cs));
      if (conflict) return void (decision = { ...rollback, conflict });
      const rows = batch(cs, prior);
      if (!rows) return void (decision = rollback);
      sig.throwIfAborted();
      if (rows.length) await tx.upsert(rows);
      const value = updating ? updateValue(rows, prior[0]) : undefined;
      await tx.record(id, encode(key, value), events(sc, id, prior, rows));
      decision = committed(value);
    });
    return out.outcome === "committed" ? (decision ?? out) : out;
  };
const updateValue = (rows: G.Justification[], prior?: G.Justification): Value => ({
  entity: body(rows[0] ?? prior),
  ...(!rows.length && { unchanged: true }),
});
const encode = (intent: string, value: Value) => (value ? canonical({ intent, value }) : intent);
const committed = (value?: Value) => value && { outcome: "committed" as const, value };
function replay(prev: string, key: string, updating: boolean, guarded: boolean) {
  const saved = updating ? (JSON.parse(prev) as { intent: string; value?: Value }) : { intent: prev, value: undefined };
  if (saved.intent === key) return committed(saved.value);
  if (guarded && !updating) return rollback;
  throw bad("request conflict");
}

async function ordered(
  tx: G.GraphTransaction,
  sc: G.Scope,
  id: string,
  key: string,
  sig: AbortSignal,
  o: G.OrderedEdge,
  prev?: string,
) {
  const result = await place(tx, o, sc.subject, prev !== undefined);
  if (result.conflict) return { ...rollback, conflict: result.conflict };
  if (prev !== undefined) return replay(prev, key, true, true);
  if (!result.edge) return rollback;
  const { position: _position, ...entity } = result.edge;
  const value: Value = { entity, ...(!result.changed && { unchanged: true as const }) };
  const rows = result.changed ? [parse({ kind: "edge", value: result.edge })] : [];
  sig.throwIfAborted();
  if (rows.length) await tx.upsert(rows);
  const history = o.action === "move" ? [] : events(sc, id, [], rows);
  await tx.record(id, encode(key, value), history);
  return committed(value);
}
