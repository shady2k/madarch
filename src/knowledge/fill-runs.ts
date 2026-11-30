/** A named run's durable projection; trace usage never supplies lifecycle or identity. */
import { type FillStateSnapshotDatabase, readRun, readRunUnitHistory, type RunRecord } from '../graph/fill-state.js';
import { readProgress, readRunEntityCounts, readRunPlans, readRunPublicationCount, readRunPublicationFacts, type RunEntityCounts } from '../graph/fill-orchestration.js';
import { readProducerOutcomes } from '../graph/producer-outcomes.js';
import type { ProducerRunOutcome } from '../fill/producer-outcomes.js';
import type { AgentUsageReport } from '../graph/agent-usage.js';
import type { RunObservedUsage } from '../adapters/agent-usage.js';
import type { FillRunView } from './model.js';
import { SKIPPED_UNIT_PHASE, type UnitState, isFinalRunPhase, isFinalUnitPhase, runPhaseOf, unitPhaseOf } from '../fill/fsm.js';
import { engineDisplay } from '../server/engine-location.js';


export interface FillRunDetailOptions {
  readonly now: number;
  readonly agentUsage?: AgentUsageReport | null;
  readonly summary?: FillRunView;
  /**
   * Read the run's own detail: what each producer answered, and what the run wrote in entities (madarch-64o5.106). The
   * runs list leaves it out, so a history of many runs spends no read on each one's entities.
   */
  readonly detail?: boolean;
  /**
   * The product the run belongs to, when the reader knows it: a location under it is the product's own, even where the
   * product stands inside the engine checkout (madarch-64o5.200).
   */
  readonly product?: string;
  /**
   * The run's own record, when the reader has just read it: a listing names a history and projects each of its runs from
   * the record it already holds, so a run's selection is read once and never a second time (ALX-2160).
   */
  readonly record?: RunRecord | null;
}

/**
 * A run's spend as its page states it, from the rows the store holds (madarch-stm0.15): the trace is no longer the source
 * of a run's spend, so a page and a listing answer one figure — the one the meter wrote and the run's cap counted.
 */
export function usageReportOf(usage: RunObservedUsage): AgentUsageReport {
  const lines = usage.rows.map((row) => ({
    kind: row.kind, field: row.field, model: row.model ?? '', plugin: row.plugin,
    inputTokens: row.inputTokens, outputTokens: row.outputTokens,
    cachedWriteTokens: row.cachedWriteTokens, cachedReadTokens: row.cachedReadTokens, totalTokens: row.totalTokens,
    cost: row.costs ?? (row.cost === null ? [] : [row.cost]),
    turns: row.turns,
    stopped: row.stopped === null || row.stoppedScope === null ? null : { bound: row.stopped, scope: row.stoppedScope },
  }));
  const stops = usage.rows.flatMap((row) => row.stopped === null || row.stoppedScope === null
    ? []
    : [{ kind: row.kind, field: row.field, model: row.model ?? '', bound: row.stopped, scope: row.stoppedScope }]);
  return {
    lines,
    inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    cachedWriteTokens: usage.cachedWriteTokens, cachedReadTokens: usage.cachedReadTokens, totalTokens: usage.totalTokens,
    cost: usage.cost, turns: usage.turns, stops,
  };
}

export async function readFillRunDetail(owner: FillStateSnapshotDatabase, runId: string, options: FillRunDetailOptions) {
  const run = options.record === undefined ? await readRun(owner, runId) : options.record;
  if (run === null) return null;
  const [units, events, plans, publishedUnits, records, outcomes, counts] = await Promise.all([
    readRunUnitHistory(owner, runId), readProgress(owner, runId), readRunPlans(owner, runId, { history: true }), readRunPublicationCount(owner, runId), readRunPublicationFacts(owner, runId),
    options.detail === true ? readProducerOutcomes(owner, { runId }) : Promise.resolve([] as readonly ProducerRunOutcome[]),
    options.detail === true ? readRunEntityCounts(owner, runId) : Promise.resolve<RunEntityCounts>({ producers: [], totals: [] }),
  ]);
  // The journal is shown the way the Logs page shows the engine's texts: an event an older engine wrote keeps the place
  // it failed in and loses the file that engine was bundled into. The stored event itself is read, never rewritten.
  const shown = engineDisplay(options.product);
  const phase = runPhaseOf(run.state);
  const finished = isFinalRunPhase(phase);
  const selected = run.context.selection;
  const statePriority: readonly (UnitState | 'superseded')[] = ['running', 'waiting_children', 'ready', 'planned', 'retry_wait', 'failed', 'blocked', 'cancelled', 'stale', 'superseded', 'skipped'];
  const groups = (selected?.groups ?? []).map((group) => {
    const ids = new Set(plans.filter((plan) => plan.stageUnitId === group.stageUnitId).map((plan) => `${plan.unitId}@${plan.generation}`));
    const matching = units.filter((unit) => ids.has(`${unit.unitId}@${unit.generation}`));
    const state = matching.length === 0 ? 'unplanned' : matching.every((unit) => unit.state === 'published') ? 'published' : statePriority.find((held) => matching.some((unit) => unit.state === held))!;
    return { kind: group.kind, group: group.group, plugin: group.plugin, done: matching.filter((unit) => unit.state === 'published').length, total: matching.length, state, phase: state === 'unplanned' ? 'waiting' : state === 'published' ? 'done' : state === 'superseded' ? SKIPPED_UNIT_PHASE : unitPhaseOf(state as import('../fill/fsm.js').UnitState) };
  });
  const completed = units.filter((unit) => unit.state === 'published').length;
  // Why a generation stands blocked, from the run's own durable words: the last `unit-blocked` event of that unit
  // generation, which every step that blocks a unit writes in the block's own transaction. A reader of the unit no
  // longer has to read the whole journal to learn what stopped it (madarch-47vw.8).
  const blockedBecause = new Map<string, string>();
  for (const event of events) {
    if (event.kind !== 'unit-blocked' || event.unitId === '' || event.generation === null) continue;
    blockedBecause.set(`${event.unitId}@${event.generation}`, shown(event.summary));
  }
  /** The cause a generation was blocked for, when the run's journal holds one for that generation. */
  const blockCause = (unit: { readonly unitId: string; readonly generation: number; readonly state: string }): string | undefined => {
    // The cause belongs to the generation that was blocked: a generation that ended as skipped keeps it, so a reader
    // of the finished run sees why the unit was left out rather than the run's own reason for skipping it. A
    // generation that was unblocked and published afterwards holds none, and a history without the event has none.
    if (unit.state !== 'blocked' && unit.state !== 'skipped') return undefined;
    return blockedBecause.get(`${unit.unitId}@${unit.generation}`);
  };
  const elapsedMs = Math.max(0, (finished || run.state === 'paused' ? run.updatedAt : options.now) - run.createdAt);
  // A changing plan is an approximation, not a promised completion time.
  const remainingMs = run.state === 'succeeded' ? 0
    : run.state === 'running' && run.context.planningClosed && completed > 0 && completed < units.length
      ? Math.round(elapsedMs * (units.length - completed) / completed) : null;
  return {
    runId, state: run.state, phase, final: finished, startedAt: new Date(run.createdAt).toISOString(), updatedAt: new Date(run.updatedAt).toISOString(),
    finishedAt: finished ? new Date(run.updatedAt).toISOString() : null,
    elapsedMs, remainingMs,
    selected: selected?.selected ?? null,
    order: selected === undefined ? options.summary?.selection?.kinds ?? null : selected.order,
    vertex: selected === undefined ? options.summary?.selection?.vertex ?? null : selected.vertex ?? null,
    groups,
    ...(options.summary === undefined ? {} : { summary: options.summary }),
    units: units.map((unit) => ({ unitId: unit.unitId, stage: unit.stageId, scope: unit.scopeKey, status: unit.state, phase: unitPhaseOf(unit.state), final: isFinalUnitPhase(unitPhaseOf(unit.state)), ...(unit.context.skippedBecause === undefined || unit.context.skippedBecause === null ? {} : { skippedBecause: unit.context.skippedBecause }), ...(blockCause(unit) === undefined ? {} : { blockedBecause: blockCause(unit)! }), generation: unit.generation, attempts: unit.context.attempt })),
    events: events.map((event) => ({ seq: event.seq, at: new Date(event.at).toISOString(), stage: event.stage, unitId: event.unitId, type: event.kind, summary: shown(event.summary) })),
    records, publishedUnits, agentUsage: options.summary?.agentUsage ?? options.agentUsage ?? null,
    ...(options.detail === true ? {
      outcomes: outcomes.map((outcome) => ({ unitId: outcome.unitId, generation: outcome.generation, kind: outcome.kind, plugin: outcome.plugin, outcome: outcome.outcome, produced: outcome.produced, ...(outcome.reason === undefined ? {} : { reason: outcome.reason }) })),
      entities: counts.producers,
      entityTotals: counts.totals,
    } : {}),
  };
}
