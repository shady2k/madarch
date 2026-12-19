import type {
  FillBudget,
  FillFact,
  FillPlan,
  FillPlanStep,
  FillProducer,
  FillProducerDescriptor,
  FillProducerReport,
  FillRunInput,
  FillRunReport,
} from "@madarch/contract-fill";
import type { ApplyOutcome, Change, Graph, Scope } from "@madarch/contract-graph";

export interface ExecResult {
  readonly report: FillProducerReport;
  readonly commitSha: string;
  readonly outcome: ApplyOutcome["outcome"];
  readonly nodesWritten: number;
  readonly edgesWritten: number;
}

function tierOf(p: FillProducer): number {
  if (p.mode === "deterministic") return p.coverage === "full" ? 0 : 1;
  return p.coverage === "full" ? 2 : 3;
}

export function describeProducer(p: FillProducer): FillProducerDescriptor {
  return Object.freeze({
    id: p.id,
    name: p.name,
    mode: p.mode,
    coverage: p.coverage,
    produces: p.produces === "*" ? "*" : Object.freeze([...p.produces]),
    ...(p.reads !== undefined ? { reads: Object.freeze([...p.reads]) } : {}),
  });
}

export function sortProducers(producers: readonly FillProducer[]): FillProducer[] {
  return producers
    .map((producer, index) => ({ producer, index, tier: tierOf(producer) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map((item) => item.producer);
}

export function selectProducers(
  producers: readonly FillProducer[],
  requested?: readonly string[],
): { readonly selected: readonly FillProducer[]; readonly skipped: readonly string[] } {
  const ordered = sortProducers(producers);
  if (!requested) return { selected: ordered, skipped: [] };
  const wanted = new Set(requested);
  const available = new Set(ordered.map((p) => p.id));
  return {
    selected: ordered.filter((p) => wanted.has(p.id)),
    skipped: [...wanted].filter((id) => !available.has(id)).sort(),
  };
}

export function buildPlan(producers: readonly FillProducer[], ids?: readonly string[]): FillPlan {
  const { selected, skipped } = selectProducers(producers, ids);
  const steps: readonly FillPlanStep[] = Object.freeze(
    selected.map((p, order) => Object.freeze({ ...describeProducer(p), order })),
  );
  return Object.freeze({ steps, skipped: Object.freeze(skipped) });
}

export function toChange(fact: FillFact, producer: FillProducer): Change {
  const prov = {
    commitSha: fact.evidence.commitSha,
    validFrom: fact.validFrom,
    evidence: fact.evidence,
    producerId: producer.id,
    fillMode: producer.mode,
  };
  if (fact.kind === "node") {
    return { kind: "node", value: { ...fact.value, id: fact.id, entityType: fact.entityType, ...prov } };
  }
  const edge = {
    ...fact.value,
    id: fact.id,
    relationType: fact.relationType,
    fromId: fact.fromId,
    toId: fact.toId,
    active: true,
    ...prov,
  };
  return { kind: "edge", value: edge };
}

export function dedupeFacts(facts: readonly FillFact[]): readonly FillFact[] {
  const byKey = new Map<string, FillFact>();
  for (const fact of facts) byKey.set(`${fact.kind}:${fact.id}`, fact);
  return [...byKey.values()];
}

export function countFacts(facts: readonly FillFact[]): { nodes: number; edges: number } {
  let nodes = 0;
  let edges = 0;
  for (const fact of facts) {
    if (fact.kind === "node") nodes += 1;
    else edges += 1;
  }
  return { nodes, edges };
}

export function producerSignal(base: AbortSignal, budget?: FillBudget): AbortSignal {
  const ms = budget?.timeoutMs;
  return ms !== undefined && Number.isFinite(ms) && ms > 0 ? AbortSignal.any([base, AbortSignal.timeout(ms)]) : base;
}

export function producerInput(input: FillRunInput, requestId: string) {
  return {
    source: input.source,
    requestId,
    ...(input.budget !== undefined ? { budget: input.budget } : {}),
    ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
    ...(input.verifiedAt !== undefined ? { verifiedAt: input.verifiedAt } : {}),
  };
}

export function batchStatus(outcome: ApplyOutcome["outcome"], problems: number): FillProducerReport["status"] {
  if (outcome === "rolled_back") return "cancelled";
  return outcome === "unknown" || problems > 0 ? "partial" : "completed";
}

export function overallStatus(
  reports: readonly FillProducerReport[],
  outcome: ApplyOutcome["outcome"],
): FillRunReport["status"] {
  if (outcome === "rolled_back") return "cancelled";
  if (outcome === "unknown") return "partial";
  if (reports.length === 0) return "completed";
  if (reports.every((r) => r.status === "failed")) return "failed";
  return reports.some((r) => r.status !== "completed") ? "partial" : "completed";
}

export function mergeOutcome(cur: ApplyOutcome["outcome"], next: ApplyOutcome["outcome"]): ApplyOutcome["outcome"] {
  if (next === "unknown" || cur === "unknown") return "unknown";
  return next === "rolled_back" || cur === "rolled_back" ? "rolled_back" : "committed";
}

export async function applyChunks(
  graph: Graph,
  chunkSize: number,
  scope: Scope,
  reqPrefix: string,
  changes: readonly Change[],
  signal: AbortSignal,
): Promise<ApplyOutcome> {
  const step = chunkSize > 0 ? chunkSize : 200;
  for (let i = 0; i < changes.length; i += step) {
    if (signal.aborted) return { outcome: "rolled_back" };
    const reqId = `${reqPrefix}:${String(Math.floor(i / step))}`;
    const res = await graph.apply(scope, reqId, changes.slice(i, i + step), signal);
    if (res.outcome !== "committed") return res;
  }
  return { outcome: "committed" };
}

export function makeFailed(producer: FillProducer, error: unknown, cancelled: boolean): ExecResult {
  const message = error instanceof Error ? error.message : String(error);
  const report: FillProducerReport = Object.freeze({
    producerId: producer.id,
    mode: producer.mode,
    coverage: producer.coverage,
    status: cancelled ? "cancelled" : "failed",
    nodes: 0,
    edges: 0,
    problems: Object.freeze([{ producerId: producer.id, message }]),
    error: message,
  });
  return { report, commitSha: "", outcome: cancelled ? "rolled_back" : "committed", nodesWritten: 0, edgesWritten: 0 };
}
