import type * as F from "@madarch/contract-fill";
export type ExecResult = { report: F.FillProducerReport; commitSha: string; outcome: F.FillOutcome };
export type AnyProducer = F.FillProducer | F.FillAgentProducer;
const tierOf = (p: AnyProducer) =>
  p.mode === "deterministic" ? (p.coverage === "full" ? 0 : 1) : p.coverage === "full" ? 2 : 3;
export const sortProducers = (ps: readonly AnyProducer[]) => [...ps].sort((a, b) => tierOf(a) - tierOf(b));
export function describeProducer(p: AnyProducer, active: ReadonlySet<string>): F.FillProducerDescriptor {
  const dec = p.produces === "*" ? [...active].sort() : [...p.produces];
  return Object.freeze({
    id: p.id,
    name: p.name,
    mode: p.mode,
    coverage: p.coverage,
    produces: p.produces === "*" ? "*" : Object.freeze([...p.produces]),
    ...(p.reads ? { reads: Object.freeze([...p.reads]) } : {}),
    availableKinds: Object.freeze(dec.filter((k) => active.has(k))),
    disabledKinds: Object.freeze(p.produces === "*" ? [] : dec.filter((k) => !active.has(k))),
  });
}
export function selectProducers(ps: readonly AnyProducer[], req?: readonly string[]) {
  const ord = sortProducers(ps);
  if (!req) return { selected: ord.filter((p) => p.mode === "deterministic"), skipped: [] as string[] };
  const [w, a] = [new Set(req), new Set(ord.map((p) => p.id))];
  return { selected: ord.filter((p) => w.has(p.id)), skipped: [...w].filter((id) => !a.has(id)).sort() };
}
export function buildPlan(ps: readonly AnyProducer[], active: ReadonlySet<string>, ids?: readonly string[]) {
  const { selected, skipped } = selectProducers(ps, ids);
  const steps = Object.freeze(selected.map((p, order) => Object.freeze({ ...describeProducer(p, active), order })));
  const uniq = (fn: (s: F.FillPlanStep) => readonly string[]) => Object.freeze([...new Set(steps.flatMap(fn))].sort());
  return Object.freeze({
    steps,
    skipped: Object.freeze(skipped),
    availableKinds: uniq((s) => s.availableKinds),
    disabledKinds: uniq((s) => s.disabledKinds),
  });
}
export function splitIntents(intents: readonly F.FillIntent[]) {
  const [es, rs] = [new Map<string, F.FillEntityIntent>(), new Map<string, F.FillRelationIntent>()];
  for (const i of intents)
    if (i.intent === "entity") es.set(i.ref, i);
    else rs.set(`${i.relationType}:${i.fromRef}:${i.toRef}`, i);
  return { entities: [...es.values()], relations: [...rs.values()] };
}
type PS = F.FillProducerReport["status"];
export const resolveFillOutcome = (unknown: boolean, written: number, cancelled: boolean): F.FillOutcome =>
  unknown ? "unknown" : written > 0 ? "committed" : cancelled ? "rolled_back" : "committed";
const batchStatus = (o: F.FillOutcome, p: number, s: number, w: number, c: boolean, err?: string): PS => {
  if (c || err !== undefined) return w > 0 ? "partial" : c ? "cancelled" : "failed";
  return o === "unknown" || p > 0 || s > 0 ? "partial" : "completed";
};
type ReportCounters = {
  nodesWritten: number;
  edgesWritten: number;
  hasUnknown: boolean;
  cancelled: boolean;
  skippedKinds: Iterable<string>;
  problems: readonly F.FillProblem[];
  commitSha: string;
  error?: string | undefined;
};
export function buildProducerReport(p: AnyProducer, c: ReportCounters): ExecResult {
  const written = c.nodesWritten + c.edgesWritten;
  const outcome = resolveFillOutcome(c.hasUnknown, written, c.cancelled);
  const status = batchStatus(outcome, c.problems.length, [...c.skippedKinds].length, written, c.cancelled, c.error);
  const skippedKinds = Object.freeze([...c.skippedKinds].sort());
  const head = { producerId: p.id, mode: p.mode, coverage: p.coverage, status };
  const counts = { nodes: c.nodesWritten, edges: c.edgesWritten, skippedKinds, problems: Object.freeze(c.problems) };
  const report = Object.freeze(c.error === undefined ? { ...head, ...counts } : { ...head, ...counts, error: c.error });
  return { report, commitSha: c.commitSha, outcome };
}
type RunAcc = { nodes: number; edges: number; sha: string; unknown: boolean; cancelled: boolean };
export const createRunAcc = (sha: string): RunAcc => ({ nodes: 0, edges: 0, sha, unknown: false, cancelled: false });
export function recordExecResult(
  acc: RunAcc,
  r: ExecResult,
  reports: F.FillProducerReport[],
  problems: F.FillProblem[],
  aborted: boolean,
): boolean {
  reports.push(r.report);
  problems.push(...r.report.problems);
  acc.sha ||= r.commitSha;
  acc.nodes += r.report.nodes;
  acc.edges += r.report.edges;
  acc.unknown ||= r.outcome === "unknown";
  acc.cancelled ||= r.outcome === "rolled_back" || aborted;
  return acc.unknown || acc.cancelled;
}
export function buildRunReport(
  runId: string,
  acc: RunAcc,
  status: F.FillRunReport["status"],
  startedAt: string,
  finishedAt: string,
  producers: readonly F.FillProducerReport[],
  problems: readonly F.FillProblem[],
  usage?: F.FillRunReport["usage"],
): F.FillRunReport {
  const outcome = resolveFillOutcome(acc.unknown, acc.nodes + acc.edges, acc.cancelled);
  const skippedKinds = Object.freeze([...new Set(producers.flatMap((r) => r.skippedKinds))].sort());
  const meta = { runId, status, commitSha: acc.sha, outcome, nodesWritten: acc.nodes, edgesWritten: acc.edges };
  return Object.freeze({
    ...meta,
    ...(usage ? { usage } : {}),
    startedAt,
    finishedAt,
    skippedKinds,
    producers: Object.freeze(producers),
    problems: Object.freeze(problems),
  });
}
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
type Loc = { path?: string; line?: number };
export const noteProblem = (t: WriteTracker, message: string, key = message, loc?: Loc): void => {
  if (t.seenMsgs.has(key)) return;
  t.seenMsgs.add(key);
  t.problems.push({ producerId: t.producer.id, ...loc, message });
};
export const recordWriteOutcome = (t: WriteTracker, outcome: F.FillOutcome, changed: boolean | undefined): boolean => {
  if (outcome === "committed" && changed !== undefined) return changed;
  if (outcome === "rolled_back") t.cancelled = true;
  else {
    t.hasUnknown = true;
    noteProblem(t, "Write change count could not be confirmed");
  }
  return ((t.stopped = true), false);
};
export function failProducerResult(p: AnyProducer, req: string, msg: string, cancelled: boolean): ExecResult {
  const t = makeTracker(p, req, cancelled && msg === "Cancelled" ? [] : [{ producerId: p.id, message: msg }]);
  t.cancelled = cancelled;
  return buildProducerReport(p, { ...t, commitSha: "", error: msg });
}
const addTokens = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
export function addUsage(a: F.FillRunReport["usage"], b: NonNullable<F.FillRunReport["usage"]>) {
  if (!a) return b;
  const totalTokens = addTokens(a.totalTokens, b.totalTokens);
  const status =
    totalTokens === null ? "unknown" : a.status === "complete" && b.status === "complete" ? "complete" : "partial";
  return { totalTokens, status } as const;
}
