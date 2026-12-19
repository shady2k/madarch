import type {
  FillFactBatch,
  FillProblem,
  FillProducer,
  FillProducerReport,
  FillRunInput,
  FillRunReport,
  FillService,
  FillStatus,
} from "@madarch/contract-fill";
import type { ApplyOutcome, Graph } from "@madarch/contract-graph";
import {
  applyChunks,
  batchStatus,
  buildPlan,
  countFacts,
  dedupeFacts,
  describeProducer,
  makeFailed,
  mergeOutcome,
  overallStatus,
  producerInput,
  producerSignal,
  selectProducers,
  sortProducers,
  toChange,
  type ExecResult,
} from "./plan.ts";

interface FillRuntime {
  readonly graph: Graph;
  readonly producers: readonly FillProducer[];
  readonly lifecycle: AbortSignal;
  readonly now: () => string;
  readonly chunkSize: number;
}

interface GraphRunState {
  running: number;
  runs: number;
  lastRun?: FillRunReport;
}

async function execBatch(
  rt: FillRuntime,
  input: FillRunInput,
  runId: string,
  p: FillProducer,
  batch: FillFactBatch,
  signal: AbortSignal,
): Promise<ExecResult> {
  const facts = dedupeFacts(batch.facts);
  const counts = countFacts(facts);
  const changes = facts.map((fact) => toChange(fact, p));
  const res = await applyChunks(rt.graph, rt.chunkSize, input.scope, `${runId}:${p.id}`, changes, signal);
  const problems: readonly FillProblem[] = Object.freeze([...(batch.problems ?? [])]);
  const ok = res.outcome === "committed";
  const report: FillProducerReport = Object.freeze({
    producerId: p.id,
    mode: p.mode,
    coverage: p.coverage,
    status: batchStatus(res.outcome, problems.length),
    nodes: counts.nodes,
    edges: counts.edges,
    problems,
  });
  return {
    report,
    commitSha: batch.commitSha,
    outcome: res.outcome,
    nodesWritten: ok ? counts.nodes : 0,
    edgesWritten: ok ? counts.edges : 0,
  };
}

async function runOne(rt: FillRuntime, input: FillRunInput, runId: string, p: FillProducer, signal: AbortSignal) {
  if (signal.aborted) return makeFailed(p, new Error("Cancelled"), true);
  try {
    const batch = await p.run(producerInput(input, `${runId}:${p.id}`), {
      signal: producerSignal(signal, input.budget),
      now: rt.now,
    });
    return await execBatch(rt, input, runId, p, batch, signal);
  } catch (error) {
    return makeFailed(p, error, signal.aborted);
  }
}

async function executeRun(
  rt: FillRuntime,
  input: FillRunInput,
  runId: string,
  signal: AbortSignal,
): Promise<FillRunReport> {
  const startedAt = rt.now();
  const { selected, skipped } = selectProducers(rt.producers, input.producers);
  const reports: FillProducerReport[] = [];
  const problems: FillProblem[] = skipped.map((id) => ({ producerId: id, message: `Producer not installed: ${id}` }));
  let [nodesWritten, edgesWritten] = [0, 0];
  let commitSha = input.source.commitSha ?? "";
  let outcome: ApplyOutcome["outcome"] = "committed";
  for (const producer of selected) {
    const res = await runOne(rt, input, runId, producer, signal);
    reports.push(res.report);
    problems.push(...res.report.problems);
    commitSha = commitSha || res.commitSha;
    nodesWritten += res.nodesWritten;
    edgesWritten += res.edgesWritten;
    outcome = mergeOutcome(outcome, res.outcome);
    if (outcome !== "committed") break;
  }
  return Object.freeze({
    runId,
    status: overallStatus(reports, outcome),
    commitSha,
    outcome,
    nodesWritten,
    edgesWritten,
    startedAt,
    finishedAt: rt.now(),
    producers: Object.freeze(reports),
    problems: Object.freeze(problems),
  });
}

export function createFillService(rt: FillRuntime): FillService {
  const states = new Map<string, GraphRunState>();
  const ordered = sortProducers(rt.producers);
  return {
    producers: () => Object.freeze(ordered.map(describeProducer)),
    plan: (ids) => buildPlan(ordered, ids),
    async run(input, signal): Promise<FillRunReport> {
      const state = states.get(input.scope.graphId) ?? { running: 0, runs: 0 };
      states.set(input.scope.graphId, state);
      state.running += 1;
      try {
        const report = await executeRun(
          rt,
          input,
          input.requestId ?? `fill-${crypto.randomUUID()}`,
          AbortSignal.any([rt.lifecycle, signal]),
        );
        state.runs += 1;
        state.lastRun = report;
        return report;
      } finally {
        state.running -= 1;
      }
    },
    status(graphId): FillStatus {
      const state = states.get(graphId);
      if (!state) return Object.freeze({ running: false, runs: 0 });
      return Object.freeze({
        running: state.running > 0,
        runs: state.runs,
        ...(state.lastRun ? { lastRun: state.lastRun } : {}),
      });
    },
  };
}
