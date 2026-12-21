import type {
  ApplyOutcome,
  Change,
  Graph,
  GraphStorage,
  Justification,
  Scope,
  SupportChange,
} from "@madarch/contract-graph";
type GraphAction =
  | SupportChange
  | (Omit<Extract<SupportChange, { action: "support" }>, "action"> & { action: "upsert" });
const [SUPPORT_KEYS, REVOKE_KEYS] = [new Set(["id", "fact", "validFrom"]), new Set(["id", "revokedAt"])];
export type Fact = { kind?: unknown; value?: Record<string, unknown> } | null;
const EPOCH = "1970-01-01T00:00:00.000Z";
const rolledBack = (msg: string): Error => Object.assign(new Error(msg), { outcome: "rolled_back" as const });
function canonicalize(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalize(x))).join(",")}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  const fields = v as Record<string, unknown>;
  const keys = Object.keys(fields)
    .sort()
    .filter((k) => fields[k] !== undefined);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(fields[k])}`).join(",")}}`;
}
function asRecord(v: unknown, allowed?: ReadonlySet<string>): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw rolledBack("Invalid justification");
  if (allowed && Object.keys(v).some((k) => !allowed.has(k))) throw rolledBack("Invalid justification");
  return v as Record<string, unknown>;
}
function reqString(v: unknown, check: (s: string) => boolean = Boolean): string {
  if (typeof v !== "string" || !check(v)) throw rolledBack("Invalid justification");
  return v;
}
const reqDate = (v: unknown) => reqString(v, (s) => Number.isFinite(Date.parse(s)));
function parseChange(c: Change): GraphAction {
  if (c.kind === "support") {
    const r = asRecord(c.value, SUPPORT_KEYS);
    if (r.fact === undefined) throw rolledBack("Missing fact");
    return { action: "support", id: reqString(r.id), fact: r.fact, validFrom: reqDate(r.validFrom) };
  }
  if (c.kind === "revoke") {
    const r = asRecord(c.value, REVOKE_KEYS);
    return { action: "revoke", id: reqString(r.id), revokedAt: reqDate(r.revokedAt) };
  }
  if (c.kind === "node" || c.kind === "edge") {
    const id = `${c.kind}:${reqString(asRecord(c.value).id)}`;
    return { action: "upsert", id, fact: { kind: c.kind, value: c.value }, validFrom: EPOCH };
  }
  throw rolledBack("Unsupported graph change");
}
function applyOne(state: Map<string, Justification>, c: GraphAction): Justification {
  if (c.action === "support" && state.has(c.id)) throw rolledBack("Support already exists");
  if (c.action !== "revoke") return { id: c.id, fact: c.fact, validFrom: c.validFrom };
  const prev = state.get(c.id);
  if (!prev || prev.revokedAt || Date.parse(c.revokedAt) < Date.parse(prev.validFrom))
    throw rolledBack("Invalid retraction");
  return { ...prev, revokedAt: c.revokedAt };
}
function applyChanges(existing: readonly Justification[], cs: readonly GraphAction[]): Justification[] {
  const state = new Map(existing.map((e) => [e.id, e]));
  for (const c of cs) state.set(c.id, applyOne(state, c));
  return [...new Set(cs.map((c) => state.get(c.id)))].filter((row) => row !== undefined);
}
export function checkScope({ graphId, subject, revision }: Scope): void {
  if (!(graphId && subject && revision)) throw rolledBack("Invalid graph scope");
}
export const isVisible = ({ validFrom, revokedAt }: Justification, at: number) =>
  Date.parse(validFrom) <= at && (revokedAt === undefined || Date.parse(revokedAt) > at);
type Value = ApplyOutcome["value"];
function replay(prior: string, intent: string, guarded: boolean): Value {
  const saved = guarded ? (JSON.parse(prior) as { intent: string; value: Value }) : undefined;
  if ((saved?.intent ?? prior) !== intent) throw rolledBack("request conflict");
  return saved?.value;
}
function matchesVersion(row: Justification | undefined, expected: number, observed: number | undefined): boolean {
  const fact = row?.fact as Fact | undefined;
  return (
    expected === observed &&
    Boolean(row && isVisible(row, Date.now()) && fact?.kind === "node" && fact.value?.version === expected)
  );
}
export const write =
  (st: GraphStorage): Graph["apply"] =>
  async (sc, reqId, changes, sig, guard) => {
    checkScope(sc);
    if (!reqId) throw rolledBack("Invalid graph request");
    if (sig.aborted) return { outcome: "rolled_back" };
    const parsed = changes.map(parseChange);
    const ids = guard ? guardedIds(changes, parsed, guard.id) : [...new Set(parsed.map((c) => c.id))];
    const intent = canonicalize(guard ? [sc.subject, guard.id, guard.expectedVersion, guard.patch] : parsed);
    const receipt: { value?: Value; conflict?: true } = {};
    const res = await st.transaction(sc, sig, async (tx) => {
      const prior = await tx.receipt(reqId);
      if (prior !== undefined) return void (receipt.value = replay(prior, intent, Boolean(guard)));
      const rows = ids.length ? await tx.getByIds(ids) : [];
      if (guard && !matchesVersion(rows[0], guard.expectedVersion, guard.observedVersion)) {
        receipt.conflict = true;
        return;
      }
      const updated = applyChanges(rows, parsed);
      sig.throwIfAborted();
      if (updated.length) await tx.upsert(updated);
      if (guard) receipt.value = guardedValue(updated, rows);
      await tx.record(reqId, guard ? canonicalize({ intent, value: receipt.value }) : intent);
    });
    if (receipt.conflict) return { outcome: "rolled_back", conflict: "version" };
    return receipt.value && res.outcome === "committed" ? { ...res, value: receipt.value } : res;
  };
function guardedIds(changes: readonly Change[], parsed: readonly GraphAction[], id: string) {
  const target = `node:${id}`;
  if (changes.length && !(changes.length === 1 && changes[0]?.kind === "node" && parsed[0]?.id === target))
    throw rolledBack("Invalid conditional node replacement");
  return [target];
}
function guardedValue(updated: readonly Justification[], rows: readonly Justification[]): Value {
  const fact = (updated[0] ?? rows[0])?.fact as Fact | undefined;
  return { entity: fact?.value, ...(!updated.length && { unchanged: true }) };
}
