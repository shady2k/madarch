/** A named run's durable projection; trace usage never supplies lifecycle or identity. */
import { type FillStateSnapshotDatabase, readRun, readRunUnitHistory, type RunRecord } from '../graph/fill-state.js';
import { readProgress, readRunEntityCounts, readRunPauseSetting, readRunPlans, readRunPublicationCount, readRunPublicationFacts, type RunEntityCounts } from '../graph/fill-orchestration.js';
import { readProducerOutcomes } from '../graph/producer-outcomes.js';
import type { ProducerRunOutcome } from '../fill/producer-outcomes.js';
import type { AgentUsageAccuracy, AgentUsageReport, AgentUsageRecord } from '../graph/agent-usage.js';
import { runUsageOf, type RunObservedUsage } from '../adapters/agent-usage.js';
import { byCodePoint } from '../model/order.js';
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

function accuracyOf(rows: readonly AgentUsageRecord[]): AgentUsageAccuracy {
  let reported = false;
  let estimated = false;
  let unknown = false;
  for (const row of rows) {
    if (row.estimate === true || (!row.reported && row.estimate == null && row.totalTokens > 0)) estimated = true;
    else if (row.reported) reported = true;
    else unknown = true;
  }
  return {
    accuracy: estimated ? 'estimated' : reported ? 'reported' : 'unknown',
    incomplete: (reported || estimated) && unknown,
  };
}

/** One usage line per kind, field and model, with the accounting coverage of its graph records. */
export function usageReportOf(usage: RunObservedUsage): AgentUsageReport {
  const groups = new Map<string, AgentUsageRecord[]>();
  for (const row of usage.rows) {
    const key = JSON.stringify([row.kind, row.field, row.model ?? '']);
    const held = groups.get(key);
    if (held === undefined) groups.set(key, [row]);
    else held.push(row);
  }
  const stops: AgentUsageReport['stops'][number][] = [];
  const lines = [...groups.values()].map((rows) => {
    const { kind, field, model: named } = rows[0]!;
    const model = named ?? '';
    const plugin = [...new Set(rows.map(row => row.plugin))].sort(byCodePoint).join(', ');
    const { run: _run, rows: _rows, reported: _reported, ...counts } = runUsageOf(usage.run, rows);
    const groupStops = new Map<string, NonNullable<AgentUsageReport['lines'][number]['stopped']>>();
    for (const row of rows) {
      if (row.stopped !== null && row.stoppedScope !== null) {
        groupStops.set(`${row.stopped}:${row.stoppedScope}`, { bound: row.stopped, scope: row.stoppedScope });
      }
    }
    const bounds = [...groupStops.entries()].sort(([left], [right]) => byCodePoint(left, right)).map(([, stop]) => stop);
    stops.push(...bounds.map(stop => ({ kind, field, model, ...stop })));
    return { kind, field, model, plugin, ...counts, stopped: bounds[0] ?? null, ...accuracyOf(rows) };
  });
  const order = (left: { kind: string; field: string; model: string }, right: { kind: string; field: string; model: string }) =>
    byCodePoint(left.kind, right.kind) || byCodePoint(left.field, right.field) || byCodePoint(left.model, right.model);
  return {
    lines: lines.sort(order),
    inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    cachedWriteTokens: usage.cachedWriteTokens, cachedReadTokens: usage.cachedReadTokens, totalTokens: usage.totalTokens,
    cost: usage.cost, turns: usage.turns, stops: stops.sort(order), ...accuracyOf(usage.rows),
  };
}

export async function readFillRunDetail(owner: FillStateSnapshotDatabase, runId: string, options: FillRunDetailOptions) {
  const run = options.record === undefined ? await readRun(owner, runId) : options.record;
  if (run === null) return null;
  const [units, events, plans, publishedUnits, records, outcomes, counts, pause] = await Promise.all([
    readRunUnitHistory(owner, runId), readProgress(owner, runId), readRunPlans(owner, runId, { history: true }), readRunPublicationCount(owner, runId), readRunPublicationFacts(owner, runId),
    options.detail === true ? readProducerOutcomes(owner, { runId }) : Promise.resolve([] as readonly ProducerRunOutcome[]),
    options.detail === true ? readRunEntityCounts(owner, runId) : Promise.resolve<RunEntityCounts>({ producers: [], totals: [] }),
    // The run's own pause, as its page reads it: why it stands paused — the soft budget's own words or nothing — and the
    // spend it pauses after next, so a reader is not left with a paused run and no bound to add to (owner's decision,
    // 2026-11-30).
    readRunPauseSetting(owner, runId),
  ]);
  // The journal is shown the way the Logs page shows the engine's texts: an event an older engine wrote keeps the place
  // it failed in and loses the file that engine was bundled into. The stored event itself is read, never rewritten.
  const shown = engineDisplay(options.product);
  const phase = runPhaseOf(run.state);
  const finished = isFinalRunPhase(phase);
  const selected = run.context.selection;
  // CLI fills record the original request in the configuration snapshot rather than in the run's selection rows.
  const targets = options.summary?.selection;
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
    // The revision a page's pause, resume and partial presses are made against: the run's own last movement, so a duplicate
    // or stale click is answered from the record instead of adding a budget twice (owner's decision, 2026-11-30).
    revision: run.updatedAt,
    ...(pause.afterTokens === null ? {} : { pauseAfterTokens: pause.afterTokens }),
    ...(pause.reason === null ? {} : { pauseReason: pause.reason }),
    finishedAt: finished ? new Date(run.updatedAt).toISOString() : null,
    elapsedMs, remainingMs,
    selected: selected?.selected ?? targets?.requested ?? null,
    order: selected === undefined ? targets?.kinds ?? null : selected.order,
    vertex: selected === undefined ? targets?.vertex ?? null : selected.vertex ?? null,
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
