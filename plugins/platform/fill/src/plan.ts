import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";

export type ExecResult = { report: F.FillProducerReport; commitSha: string; outcome: F.FillOutcome };
export type AnyProducer = F.FillProducer | F.FillAgentProducer;

export function discoverKinds(ops: Operations) {
  const names = new Set(ops.list());
  const writable = new Map<string, string>();
  const linkable = new Map<string, string>();
  const readable = new Set<string>();
  for (const name of names) {
    if (!name.endsWith(".upsert")) continue;
    const pfx = name.slice(0, -7);
    const kind = ops.describe(name)?.entityKind;
    if (!kind || !names.has(`${pfx}.schema`)) continue;
    writable.set(kind, pfx);
    if (names.has(`${pfx}.relation.link`)) linkable.set(kind, pfx);
    if (names.has(`${pfx}.resolve`)) readable.add(pfx);
  }
  return { writable, linkable, readable };
}
export type KindCatalog = ReturnType<typeof discoverKinds>;

const tierOf = (p: AnyProducer) => (p.mode === "deterministic" ? (p.coverage === "full" ? 0 : 1) : p.coverage === "full" ? 2 : 3);
export const sortProducers = (ps: readonly AnyProducer[]) => [...ps].sort((a, b) => tierOf(a) - tierOf(b));

export function describeProducer(p: AnyProducer, active: ReadonlySet<string>): F.FillProducerDescriptor {
  const dec = p.produces === "*" ? [...active].sort() : [...p.produces];
  const { id, name, mode, coverage } = p;
  return Object.freeze({
    id, name, mode, coverage,
    produces: p.produces === "*" ? "*" : Object.freeze([...p.produces]),
    ...(p.reads ? { reads: Object.freeze([...p.reads]) } : {}),
    availableKinds: Object.freeze(dec.filter((k) => active.has(k))),
    disabledKinds: Object.freeze(p.produces === "*" ? [] : dec.filter((k) => !active.has(k))),
  });
}

export function selectProducers(ps: readonly AnyProducer[], req?: readonly string[]) {
  const ord = sortProducers(ps);
  if (!req) return { selected: ord.filter((p) => p.mode === "deterministic"), skipped: [] as string[] };
  const w = new Set(req);
  const a = new Set(ord.map((p) => p.id));
  return { selected: ord.filter((p) => w.has(p.id)), skipped: [...w].filter((id) => !a.has(id)).sort() };
}

export function buildPlan(ps: readonly AnyProducer[], active: ReadonlySet<string>, ids?: readonly string[]): F.FillPlan {
  const { selected, skipped } = selectProducers(ps, ids);
  const steps = Object.freeze(selected.map((p, order) => Object.freeze({ ...describeProducer(p, active), order })));
  const uniq = (fn: (s: F.FillPlanStep) => readonly string[]) => Object.freeze([...new Set(steps.flatMap(fn))].sort());
  return Object.freeze({ steps, skipped: Object.freeze(skipped), availableKinds: uniq((s) => s.availableKinds), disabledKinds: uniq((s) => s.disabledKinds) });
}

export function splitIntents(intents: readonly F.FillIntent[]) {
  const es = new Map<string, F.FillEntityIntent>();
  const rs = new Map<string, F.FillRelationIntent>();
  for (const i of intents)
    if (i.intent === "entity") es.set(i.ref, i);
    else rs.set(`${i.relationType}:${i.fromRef}:${i.toRef}`, i);
  return { entities: [...es.values()], relations: [...rs.values()] };
}

type PS = F.FillProducerReport["status"];
export const batchStatus = (o: F.FillOutcome, p: number, s: number, w: number, c: boolean, err?: string): PS => {
  if (c || err !== undefined) return w > 0 ? "partial" : c ? "cancelled" : "failed";
  return o === "unknown" || p > 0 || s > 0 ? "partial" : "completed";
};

export const overallStatus = (rs: readonly F.FillProducerReport[], o: F.FillOutcome): F.FillRunReport["status"] => {
  if (o === "rolled_back") return "cancelled";
  if (o === "unknown") return "partial";
  if (rs.length && rs.every((r) => r.status === "failed")) return "failed";
  return rs.some((r) => r.status !== "completed") ? "partial" : "completed";
};
