import type { ApplyOutcome, Change, Graph, GraphStorage } from "@madarch/contract-graph";
import type { Justification, Scope, SupportChange } from "@madarch/contract-graph";
type Sup = Extract<SupportChange, { action: "support" }>;
type GraphAction = SupportChange | (Omit<Sup, "action"> & { action: "upsert" });
const [SUPPORT_KEYS, REVOKE_KEYS] = [new Set(["id", "fact", "validFrom"]), new Set(["id", "revokedAt"])];
export type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
const rolledBack = (msg: string): Error => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
function canonicalize(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalize(x))).join(",")}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  const f = v as Record<string, unknown>;
  const ks = Object.keys(f).sort();
  return `{${ks.flatMap((k) => (f[k] === undefined ? [] : [`${JSON.stringify(k)}:${canonicalize(f[k])}`])).join(",")}}`;
}
const asRecord = (v: unknown, allowed?: ReadonlySet<string>): Rec => {
  if (!v || typeof v !== "object" || Array.isArray(v) || (allowed && Object.keys(v).some((k) => !allowed.has(k))))
    throw rolledBack("Invalid justification");
  return v as Rec;
};
const reqString = (v: unknown, check: (s: string) => boolean = Boolean): string => {
  if (typeof v !== "string" || !check(v)) throw rolledBack("Invalid justification");
  return v;
};
const reqDate = (v: unknown) => reqString(v, (s) => Number.isFinite(Date.parse(s)));
function parseChange(c: Change): GraphAction {
  if (c.kind === "support" || c.kind === "revoke") {
    const r = asRecord(c.value, c.kind === "support" ? SUPPORT_KEYS : REVOKE_KEYS);
    if (c.kind === "revoke") return { action: "revoke", id: reqString(r.id), revokedAt: reqDate(r.revokedAt) };
    if (r.fact === undefined) throw rolledBack("Missing fact");
    return { action: "support", id: reqString(r.id), fact: r.fact, validFrom: reqDate(r.validFrom) };
  }
  if (c.kind !== "node" && c.kind !== "edge") throw rolledBack("Unsupported graph change");
  const id = `${c.kind}:${reqString(asRecord(c.value).id)}`;
  return { action: "upsert", id, fact: { kind: c.kind, value: c.value }, validFrom: "1970-01-01T00:00:00.000Z" };
}
function applyOne(state: Map<string, Justification>, c: GraphAction): Justification {
  if (c.action === "support" && state.has(c.id)) throw rolledBack("Support already exists");
  if (c.action !== "revoke") return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  const p = state.get(c.id);
  if (!p || p.revokedAt || Date.parse(c.revokedAt) < Date.parse(p.validFrom)) throw rolledBack("Invalid retraction");
  return { ...p, revokedAt: c.revokedAt };
}
function applyChanges(existing: readonly Justification[], cs: readonly GraphAction[]): Justification[] {
  const state = new Map(existing.map((e) => [e.id, e]));
  for (const c of cs) state.set(c.id, applyOne(state, c));
  return [...new Set(cs.map((c) => state.get(c.id)))].filter((row) => row !== undefined);
}
export const checkScope = ({ graphId, subject, revision }: Scope): void => {
  if (!(graphId && subject && revision)) throw rolledBack("Invalid graph scope");
};
export const isVisible = ({ validFrom, revokedAt }: Justification, at: number) =>
  Date.parse(validFrom) <= at && (revokedAt === undefined || Date.parse(revokedAt) > at);
type Value = ApplyOutcome["value"];
const replay = (prior: string, intent: string, guarded: boolean): Value => {
  const saved = guarded ? (JSON.parse(prior) as { intent: string; value: Value }) : undefined;
  if ((saved?.intent ?? prior) !== intent) throw rolledBack("request conflict");
  return saved?.value;
};
const matchesVersion = (row: Justification | undefined, exp: number, obs: number | undefined): boolean => {
  const f = row?.fact as Fact;
  return exp === obs && Boolean(row && isVisible(row, Date.now()) && f?.kind === "node" && f.value?.version === exp);
};
type Rec = Record<string, unknown>;
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined);
const pick = (r: Rec | undefined, ks: readonly string[]) =>
  ks.map((k) => r?.[k]).find((v): v is string => typeof v === "string" && Boolean(v));
const clean = (r: Rec) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
function topicOf(k: string | undefined, rev: boolean, ex: boolean) {
  if (k === "node") return rev ? "entity.deleted" : ex ? "entity.updated" : "entity.created";
  if (k === "edge") return rev ? "relation.deleted" : "relation.created";
  return rev ? "graph.revoked" : "graph.supported";
}
function buildEvents(sc: Scope, reqId: string, prev: readonly Justification[], items: readonly Justification[]) {
  if (!items.length) return undefined;
  const [ex, at] = [new Set(prev.filter((r) => !r.revokedAt).map((r) => r.id)), new Date().toISOString()];
  return items.map((it, i) => {
    const f = obj(it.fact);
    const [k, v] = [pick(f, ["kind"]), obj(f?.value)];
    const [et, eid] = [pick(v, ["entityType", "type"]), pick(v, ["id"]) ?? it.id];
    const payload = clean({ id: it.id, kind: k, entityType: et, version: v?.version, revokedAt: it.revokedAt });
    const topic = topicOf(k, Boolean(it.revokedAt), ex.has(it.id));
    const base = { id: `${reqId}:${String(i)}`, workspaceId: sc.graphId, topic, entityId: eid, actor: sc.subject };
    const summary = pick(v, ["title", "name"]) ?? eid;
    return { ...base, ...(et ? { entityType: et } : {}), summary, payload, occurredAt: at };
  });
}
const guardedIds = (cs: readonly Change[], parsed: readonly GraphAction[], id: string) => {
  if (cs.length && !(cs.length === 1 && cs[0]?.kind === "node" && parsed[0]?.id === `node:${id}`))
    throw rolledBack("Invalid conditional node replacement");
  return [`node:${id}`];
};
const guardedValue = (u: readonly Justification[], rows: readonly Justification[]): Value => ({
  entity: ((u[0] ?? rows[0])?.fact as Fact | undefined)?.value,
  ...(!u.length && { unchanged: true }),
});
export const write =
  (st: GraphStorage): Graph["apply"] =>
  async (sc, reqId, changes, sig, g) => {
    checkScope(sc);
    if (!reqId) throw rolledBack("Invalid graph request");
    if (sig.aborted) return { outcome: "rolled_back" };
    const parsed = changes.map(parseChange);
    const ids = g ? guardedIds(changes, parsed, g.id) : [...new Set(parsed.map((c) => c.id))];
    const intent = canonicalize(g ? [sc.subject, g.id, g.expectedVersion, g.patch] : parsed);
    const receipt: { value?: Value; conflict?: true } = {};
    const res = await st.transaction(sc, sig, async (tx) => {
      const prior = await tx.receipt(reqId);
      if (prior !== undefined) return void (receipt.value = replay(prior, intent, Boolean(g)));
      const rows = ids.length ? await tx.getByIds(ids) : [];
      if (g && !matchesVersion(rows[0], g.expectedVersion, g.observedVersion)) return void (receipt.conflict = true);
      const updated = applyChanges(rows, parsed);
      sig.throwIfAborted();
      if (updated.length) await tx.upsert(updated);
      if (g) receipt.value = guardedValue(updated, rows);
      const rec = g ? canonicalize({ intent, value: receipt.value }) : intent;
      await tx.record(reqId, rec, buildEvents(sc, reqId, rows, updated));
    });
    if (receipt.conflict) return { outcome: "rolled_back", conflict: "version" };
    return receipt.value && res.outcome === "committed" ? { ...res, value: receipt.value } : res;
  };
