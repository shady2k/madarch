import { createHash } from 'node:crypto';
import { reportedNewTokens } from '../fill/agent-meter.js';
/** A named run's durable projection; trace usage never supplies lifecycle or identity. */
import { type FillStateSnapshotDatabase, readRun, readRunUnitHistory, type RunRecord } from '../graph/fill-state.js';
import { readProgress, readRunEntityCounts, readRunBounds, readRunListFacts, readRunPauseSetting, readRunPlans, readRunPublicationTotals, readRunStepHistory, stepChangeUnitKey, traceStepChangeUnits, type RunPauseSetting, type RunStepChange, type StepChangeHistory, type UnitPlanRecord } from '../graph/fill-orchestration.js';
import { readProducerOutcomes } from '../graph/producer-outcomes.js';
import type { AgentUsageAccuracy, AgentUsageReport, AgentUsageRecord } from '../graph/agent-usage.js';
import { runUsageOf, type RunObservedUsage } from '../adapters/agent-usage.js';
import { byCodePoint } from '../model/order.js';
import type { FillRunView } from './model.js';
import { SKIPPED_UNIT_PHASE, type UnitState, isFinalUnitState, isFinalRunPhase, isFinalUnitPhase, runPhaseOf, unitPhaseOf } from '../fill/fsm.js';
import { engineDisplay } from '../server/engine-location.js';
import { blockCauseOf, skipCauseOf } from '../fill/wait-cause.js';
import { producerClean, producerSucceeded } from '../fill/producer-outcomes.js';
import { refusalOf } from './refusal-code.js';
import { readGenerationsQuestions, readRunQuestions, type AskedQuestion } from '../graph/questions.js';
import type { QuestionProjection } from './question-projection.js';
import type { GraphContract } from '../graph/contract.js';

import { fillStepOutcome, submissionHistoryEntry, type FillStep, type FillStepChangePage, type FillStepOutcome, type FillStepObservation, type FillStepDefinition } from '../model/fill-step-view.js';
import { readUnitGraphUidIn } from '../graph/fill-state.js';
import { readUnitSubmissionReceiptsIn } from '../graph/operation-host.js';
import { countFillSteps, fillStepKey, projectFillSteps, runnableSteps } from './fill-steps.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, unitIdFor } from '../fill/orchestrator.js';
import { FINALIZE_RETIREMENTS_UNIT, finalizeRetirementsScheduling, PLUGIN_TURN_STAGE_ID } from '../fill/plugin-turns.js';
import type { ProducerOutcome, ProducerRunOutcome } from '../fill/producer-outcomes.js';


export interface FillRunDetailOptions {
  readonly now: number;
  readonly stepPlan?: readonly FillStepDefinition[];
  readonly pluginExecutors?: ReadonlyMap<string, 'agent' | 'plugin'>;
  readonly executionModel?: string;
  readonly agentUsage?: AgentUsageReport | null;
  readonly summary?: FillRunView;
  /**
   * Read the run's journal, generations and producer outcomes for its own page.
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
  /**
   * The question kind and its own field names, when the product binds them: a run's page names the questions its agent
   * attempts opened beside the cause that stopped it (ALX-3472).
   */
  readonly question?: QuestionProjection;
  /** The graph contract the product's manifest makes: a product kind's own properties are read against it (ALX-3472). */
  readonly contract?: GraphContract;
  /** Previously classified step-history changes at a committed store stamp, so incremental reads scan only newer assertions. */
  readonly previousStepHistory?: { readonly stamp: string; readonly changes: readonly RunStepChange[] };
  /** Callback receiving the full step-history result from this snapshot so callers can retain it for incremental reads. */
  readonly onStepHistory?: (history: StepChangeHistory) => void;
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
  const newTokens = reportedNewTokens(usage.rows);
  return {
    lines: lines.sort(order), newTokens: newTokens.reported ? newTokens.tokens : null,
    inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    cachedWriteTokens: usage.cachedWriteTokens, cachedReadTokens: usage.cachedReadTokens, totalTokens: usage.totalTokens,
    cost: usage.cost, turns: usage.turns, stops: stops.sort(order), ...accuracyOf(usage.rows),
  };
}

type RunListFacts = Awaited<ReturnType<typeof readRunListFacts>>;

function projectFillRun(run: RunRecord, options: FillRunDetailOptions, facts: RunListFacts, pause: RunPauseSetting) {
  const { units, publications } = facts;
  const { runId } = run;
  const phase = runPhaseOf(run.state);
  const finished = isFinalRunPhase(phase);
  const selected = run.context.selection;
  // CLI fills record the original request in the configuration snapshot rather than in the run's selection rows.
  const targets = options.summary?.selection;
  const statePriority: readonly (UnitState | 'superseded')[] = ['running', 'waiting_children', 'ready', 'planned', 'retry_wait', 'failed', 'blocked', 'cancelled', 'stale', 'superseded', 'skipped'];
  const byGroup = new Map<string, RunListFacts['units']>();
  for (const unit of units) {
    if (unit.group === undefined) continue;
    const states = byGroup.get(unit.group) ?? [];
    states.push(unit);
    byGroup.set(unit.group, states);
  }
  const groups = (selected?.groups ?? []).map((group) => {
    const matching = byGroup.get(group.stageUnitId) ?? [];
    const done = matching.reduce((count, unit) => count + (unit.state === 'published' ? unit.count : 0), 0);
    const total = matching.reduce((count, unit) => count + unit.count, 0);
    const state = total === 0 ? 'unplanned' : done === total ? 'published' : statePriority.find(held => matching.some(unit => unit.state === held))!;
    return { kind: group.kind, group: group.group, plugin: group.plugin, done, total, state, phase: state === 'unplanned' ? 'waiting' : state === 'published' ? 'done' : state === 'superseded' ? SKIPPED_UNIT_PHASE : unitPhaseOf(state) };
  });
  const totalUnits = units.reduce((count, unit) => count + unit.count, 0);
  const completed = units.reduce((count, unit) => count + (unit.state === 'published' ? unit.count : 0), 0);
  const elapsedMs = Math.max(0, (finished || run.state === 'paused' ? run.updatedAt : options.now) - run.createdAt);
  // A changing plan is an approximation, not a promised completion time.
  const remainingMs = run.state === 'succeeded' ? 0
    : run.state === 'running' && run.context.planningClosed && completed > 0 && completed < totalUnits
      ? Math.round(elapsedMs * (totalUnits - completed) / completed) : null;
  const summary = {
    runId, state: run.state, phase, final: finished,
    ...(run.admission === undefined ? {} : { planDigest: run.admission.planDigest, executor: run.admission.executor }),
    startedAt: new Date(run.createdAt).toISOString(), updatedAt: new Date(run.updatedAt).toISOString(),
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
    publishedUnits: publications.units,
    publishedEntities: publications.entities,
    publishedRelations: publications.relations,
    ...(options.summary?.tokenCap === undefined ? {} : { tokenCap: options.summary.tokenCap }),
    agentUsage: options.summary?.agentUsage ?? options.agentUsage ?? null,
  };
  const failedUnits = units.reduce((count, unit) => count + (unitPhaseOf(unit.state) === 'failed' ? unit.count : 0), 0);
  return { summary, totalUnits, failedUnits, recordCount: publications.facts };
}

/** Keep the snapshot facts in the history cache and derive elapsed time at each read. */
export async function prepareFillRunListEntry(owner: FillStateSnapshotDatabase, run: RunRecord, summary: FillRunView) {
  const [facts, pause] = await Promise.all([readRunListFacts(owner, run.runId), readRunPauseSetting(owner, run.runId)]);
  return (now: number) => {
    const { summary: view, ...counts } = projectFillRun(run, { now, summary }, facts, pause);
    return { ...view, ...counts };
  };
}

export async function readFillRunDetail(owner: FillStateSnapshotDatabase, runId: string, options: FillRunDetailOptions) {
  const run = options.record === undefined ? await readRun(owner, runId) : options.record;
  if (run === null) return null;
  const question = options.question;
  const [facts, pause, detail] = await Promise.all([
    options.detail === true
      ? Promise.all([readRunUnitHistory(owner, runId), readRunPlans(owner, runId, { history: true }), readRunPublicationTotals(owner, runId)]).then(([units, plans, publications]) => {
        const groups = new Map(plans.map(plan => [`${plan.unitId}@${plan.generation}`, plan.stageUnitId]));
        return { units: units.map(unit => ({ state: unit.state, group: groups.get(`${unit.unitId}@${unit.generation}`), count: 1 })), publications, history: units, plans };
      })
      : readRunListFacts(owner, runId).then(result => ({ ...result, history: [], plans: [] })),
    // The run's own pause, as its page reads it: why it stands paused — the soft budget's own words or nothing — and the
    // spend it pauses after next, so a reader is not left with a paused run and no bound to add to (owner's decision,
    // 2026-11-30).
    readRunPauseSetting(owner, runId),
    options.detail === true ? Promise.all([readProgress(owner, runId), readProducerOutcomes(owner, { runId }), readRunEntityCounts(owner, runId), readRunBounds(owner, runId), readRunStepHistory(owner, runId, undefined, options.previousStepHistory)]) : undefined,
  ]);
  const { summary, ...totals } = projectFillRun(run, options, facts, pause);
  if (detail === undefined) return { ...summary, ...totals };
  const { publications } = facts;
  // The questions this run's own attempts opened (ALX-3472), read with the detail alone: a listing pays for none of them.
  const questions = question === undefined ? undefined : await owner.transaction('snapshot', async executor => await readRunQuestions(executor, runId, question, options.contract));

  const [events, outcomes, counts, bounds, changes] = detail;
  options.onStepHistory?.(changes);
  // The journal uses the same display paths as the Logs page.
  const shown = engineDisplay(options.product);
  const blockedBecause = new Map<string, string>();
  // The recorded sentence itself, for resolving which unit a block waits on; only the display copy above leaves this module.
  const blockedSentences = new Map<string, string>();
  for (const event of events) {
    if (event.kind === 'unit-blocked' && event.unitId !== '' && event.generation !== null) {
      blockedBecause.set(`${event.unitId}@${event.generation}`, shown(event.summary));
      blockedSentences.set(`${event.unitId}@${event.generation}`, event.summary);
    }
  }
  // A skipped generation keeps its last block cause. An unblocked and published generation has no block cause.
  const blockCause = (unit: { readonly unitId: string; readonly generation: number; readonly state: string }): string | undefined =>
    unit.state === 'blocked' || unit.state === 'skipped' ? blockedBecause.get(`${unit.unitId}@${unit.generation}`) : undefined;
  const waitSentence = (unit: { readonly unitId: string; readonly generation: number; readonly state: string }): string | undefined =>
    unit.state === 'blocked' || unit.state === 'skipped' ? blockedSentences.get(`${unit.unitId}@${unit.generation}`) : undefined;
  // One pass over the completions the run already holds, indexed by unit and generation: a waiting unit then costs one
  // lookup, never a scan of every completion in the run (ADR 0042, U1).
  const completions = new Map<string, Map<number, (typeof outcomes)[number]>>();
  for (const outcome of outcomes) {
    const held = completions.get(outcome.unitId) ?? new Map<number, (typeof outcomes)[number]>();
    held.set(outcome.generation, outcome);
    completions.set(outcome.unitId, held);
  }
  /**
   * The completion of exactly the unit and generation a wait names. A sentence an older build wrote recorded no
   * generation, and it resolves only where this run holds one completion of that unit: a later generation's answer is
   * never handed to a reader as the cause of an earlier block.
   */
  const completionOf = (unitId: string, generation: number | undefined) => {
    const held = completions.get(unitId);
    if (held === undefined) return undefined;
    if (generation !== undefined) return held.get(generation);
    return held.size === 1 ? [...held.values()][0] : undefined;
  };
  const producerView = (outcome: (typeof outcomes)[number]) => {
    // A refusal the engine recorded keeps its code beside its sentence (ALX-3148, item 5): the page words the code, and
    // the sentence — with the local path and the closure's hash — stands behind the disclosure.
    const refusal = refusalOf(outcome.reason);
    return {
      unitId: outcome.unitId, generation: outcome.generation, kind: outcome.kind, plugin: outcome.plugin,
      outcome: outcome.outcome, produced: outcome.produced,
      ...(outcome.producedIn === undefined ? {} : { reused: true as const, producedIn: outcome.producedIn, ...(outcome.sourceOutcome === undefined ? {} : { answer: outcome.sourceOutcome }) }),
      ...(outcome.end === undefined ? {} : { end: outcome.end }),
      ...(outcome.problems === undefined ? {} : { problems: outcome.problems }),
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
      ...(refusal === undefined ? {} : { refusal }),
    };
  };
  /** What a blocked or a skipped unit waits on: the unit the sentence names, the generation it checked, and that answer. */
  const waitOf = (unit: { readonly unitId: string; readonly generation: number; readonly state: string; readonly context: { readonly skippedBecause?: string | null } }) => {
    if (unit.state !== 'blocked' && unit.state !== 'skipped') return undefined;
    const sentence = waitSentence(unit);
    if (sentence !== undefined) {
      const cause = blockCauseOf(sentence);
      if (cause.kind === 'child') return { cause: cause.kind };
      if (cause.kind === 'missing-parent') {
        const producers = cause.producers.map(producer => {
          const completion = completionOf(producer.unitId, producer.generation);
          return { ...producer, ...(completion === undefined ? {} : { completion: producerView(completion) }) };
        });
        const first = producers[0];
        return { cause: cause.kind, parentKind: cause.parentKind, ...(cause.parentKinds === undefined ? {} : { parentKinds: cause.parentKinds }), producers, ...(first === undefined ? {} : { unitId: first.unitId, generation: first.generation, ...(first.completion === undefined ? {} : { completion: first.completion }) }) };
      }
      if (cause.kind === 'producer' || cause.kind === 'root') {
        const completion = completionOf(cause.unitId, cause.generation);
        return {
          cause: cause.kind, unitId: cause.unitId,
          ...(cause.generation === undefined ? {} : { generation: cause.generation }),
          ...(completion === undefined ? {} : { completion: producerView(completion) }),
        };
      }
    }
    // A generation the run left unstarted because another failed: the skip names that unit and the generation it was.
    const skipped = unit.context.skippedBecause === undefined || unit.context.skippedBecause === null ? undefined : skipCauseOf(unit.context.skippedBecause);
    if (skipped?.kind !== 'failed-unit') return undefined;
    const completion = completionOf(skipped.unitId, skipped.generation);
    return {
      cause: skipped.kind, unitId: skipped.unitId,
      ...(skipped.generation === undefined ? {} : { generation: skipped.generation }),
      ...(completion === undefined ? {} : { completion: producerView(completion) }),
    };
  };
  const partialReason = () => {
    const stopped = new Map<string, string>();
    for (const event of events) {
      if (event.unitId !== '' && (event.kind === 'unit-failed' || event.kind === 'unit-blocked')) {
        stopped.set(JSON.stringify([event.unitId, event.generation]), event.summary);
      }
    }
    const reasons = facts.history.filter(unit => unit.state !== 'stale').flatMap(unit => {
      const key = JSON.stringify([unit.unitId, unit.generation]);
      const outcome = completionOf(unit.unitId, unit.generation);
      const reason = unit.state === 'published'
        ? outcome !== undefined && !producerSucceeded(outcome.outcome) ? outcome.reason || outcome.outcome : undefined
        : stopped.get(key) ?? unit.context.skippedBecause;
      return reason == null ? [] : [`${unit.unitId}: ${reason}`];
    });
    const completion = events.findLast(event => event.kind === 'run-completed-partial')?.summary;
    return shown([completion, ...reasons].filter(Boolean).join('; ') || 'The run ended with incomplete coverage.');
  };
  // Every unit's wait is worked out once: the rows below show it, and the questions a producer's generation asked are read
  // from the same wait (ALX-3959).
  const waits = new Map(facts.history.map(unit => [`${unit.unitId}@${String(unit.generation)}`, waitOf(unit)] as const));
  /**
   * The questions the producer generation each waiting unit names asked, whatever run asked them (ALX-3959): a run that
   * inherited another run's answer shows the question that answer opened, and that question belongs to the earlier run's
   * attempts. One read per named generation, and none at all when no wait names one: a healthy run pays for no
   * transaction here, and the pairs are collected before it opens (the review of ALX-3959, finding 4).
   */
  const pairKey = (unitId: string, generation: number) => JSON.stringify([unitId, generation]);
  const ownQuestions = new Map<string, AskedQuestion[]>();
  for (const asked of questions ?? []) {
    const key = pairKey(asked.unit, asked.generation);
    const held = ownQuestions.get(key) ?? [];
    held.push(asked);
    ownQuestions.set(key, held);
  }
  const waitPairs = (wait: WaitReference | undefined) => {
    if (wait === undefined) return [];
    const pairs = 'producers' in wait && wait.producers !== undefined ? wait.producers : [wait];
    return pairs.flatMap(pair => 'unitId' in pair && pair.unitId !== undefined && 'generation' in pair && pair.generation !== undefined ? [{ unitId: pair.unitId, generation: pair.generation }] : []);
  };
  const askedPairs = question === undefined ? [] : [...new Map([...waits.values()].flatMap(waitPairs).map(pair => [pairKey(pair.unitId, pair.generation), pair] as const)).values()];
  const generationQuestions = askedPairs.length === 0 ? new Map<string, AskedQuestion[]>()
    : await owner.transaction('snapshot', executor => readGenerationsQuestions(executor, askedPairs, question!, options.contract));
  const waitedQuestions = (wait: WaitReference | undefined) => [...new Map(waitPairs(wait).flatMap(pair => generationQuestions.get(pairKey(pair.unitId, pair.generation)) ?? []).map(asked => [asked.uid, asked] as const)).values()];
  const steps = runSteps({
    run, stepPlan: options.stepPlan, pluginExecutors: options.pluginExecutors, executionModel: options.executionModel, units: facts.history, plans: facts.plans, events, outcomes, changes, questions,
    retries: bounds.retries ?? run.admission?.settings.retries ?? DEFAULT_ORCHESTRATOR_LIMITS.retries,
    waitSentence: blockCause, shown, waits, ownQuestions, waitedQuestions,
  });
  const agentSteps = new Map(steps.filter(step => step.executorType === 'agent').map(step => [step.unitId, step.stepKey]));
  const receiptUnits = facts.history.filter(unit => agentSteps.has(unit.unitId)).sort((first, second) => first.generation - second.generation);
  const histories = new Map<string, NonNullable<FillStep['submissionHistory']>>();
  if (receiptUnits.length > 0) await owner.transaction('snapshot', async tx => {
    for (const { unitId, generation } of receiptUnits) {
      const uid = await readUnitGraphUidIn(tx, unitId, generation);
      if (uid === undefined) continue;
      const history = (await readUnitSubmissionReceiptsIn(tx, uid)).flatMap(({ answer }) => {
        const receipt = answer as { confirmationOrder?: unknown; items?: unknown } | undefined;
        const order = receipt?.confirmationOrder;
        if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 1 || !Array.isArray(receipt?.items)) return [];
        return receipt.items.flatMap(item => {
          const parsed = submissionHistoryEntry.safeParse(item);
          return parsed.success ? [{ ...parsed.data, generation, confirmationOrder: order }] : [];
        });
      }).sort((first, second) => first.confirmationOrder - second.confirmationOrder);
      const stepKey = agentSteps.get(unitId)!;
      if (history.length > 0) histories.set(stepKey, [...histories.get(stepKey) ?? [], ...history]);
    }
  });
  const displayedSteps = steps.map(step => histories.has(step.stepKey)
    ? { ...step, submissionHistory: histories.get(step.stepKey)! } : step);
  return {
    ...summary,
    steps: displayedSteps, runnableCount: runnableSteps(steps),
    planningClosed: run.context.planningClosed, stepCounters: countFillSteps(steps),
    ...(run.state === 'completed_partial' ? { error: partialReason() } : {}),
    units: facts.history.map((unit) => {
      const wait = waits.get(`${unit.unitId}@${String(unit.generation)}`);
      const asked = waitedQuestions(wait);
      return {
        unitId: unit.unitId, stage: unit.stageId, scope: unit.scopeKey, status: unit.state, phase: unitPhaseOf(unit.state), final: isFinalUnitPhase(unitPhaseOf(unit.state)),
        ...(unit.context.skippedBecause === undefined || unit.context.skippedBecause === null ? {} : { skippedBecause: unit.context.skippedBecause }),
        ...(blockCause(unit) === undefined ? {} : { blockedBecause: blockCause(unit)! }),
        ...(wait === undefined ? {} : { wait: { ...wait, ...(asked === undefined ? {} : { questions: asked }) } }),
        generation: unit.generation, attempts: unit.context.attempt,
      };
    }),
    events: events.map((event) => ({ seq: event.seq, at: new Date(event.at).toISOString(), stage: event.stage, unitId: event.unitId, type: event.kind, summary: shown(event.summary) })),
    records: publications.facts,
    outcomes: outcomes.map(producerView),
    ...(questions === undefined ? {} : { questions: questions satisfies readonly (AskedQuestion & { readonly unit: string })[] }),
    entities: counts.producers,
    entityTotals: counts.totals,
  };
}

const projectedOutcome: Record<ProducerOutcome, FillStepOutcome> = {
  completed: 'completed', unchanged: 'unchanged', empty: 'confirmed-empty', inapplicable: 'inapplicable',
  abstained: 'insufficient-evidence', failed: fillStepOutcome.enum.failure,
};

function completedStepOutcome(result: ProducerRunOutcome): FillStepOutcome {
  if (result.end === 'partial' || (result.problems ?? 0) > 0) return 'insufficient-evidence';
  return projectedOutcome[result.sourceOutcome ?? result.outcome];
}

function stepOutcome(unit: Awaited<ReturnType<typeof readRunUnitHistory>>[number], outcome: ProducerRunOutcome | undefined, question: boolean): FillStepOutcome | null {
  if (unit.state === 'failed' || outcome?.outcome === 'failed') return fillStepOutcome.enum.failure;
  if (outcome === undefined || unit.state !== 'published') return null;
  return question && producerClean(outcome) ? fillStepOutcome.enum.question : completedStepOutcome(outcome);
}

type WaitReference = { readonly cause: string; readonly unitId?: string; readonly generation?: number; readonly producers?: readonly { readonly unitId: string; readonly generation: number }[] };

const changeTypes = ['created', 'updated', 'retired'] as const;
const defaultChangeLimit = 50;
type StepChanges = Pick<FillStep['changes'], typeof changeTypes[number]>;

function countStepChanges(changes: StepChanges) {
  return { created: changes.created.length, updated: changes.updated.length, retired: changes.retired.length };
}

function pageStepChanges(runId: string, step: string, changes: StepChanges, cursor?: string, limit = defaultChangeLimit): FillStepChangePage | 'stale' {
  const counts = countStepChanges(changes);
  const total = counts.created + counts.updated + counts.retired;
  const [at, expected] = cursor?.split(':') ?? [];
  const offset = Number(at ?? 0);
  if (cursor !== undefined && (!Number.isSafeInteger(offset) || offset <= 0 || String(offset) !== at || cursor !== `${at}:${expected}`)) return 'stale';
  const end = Math.min(offset + limit, total);
  let digest: string | undefined;
  if (cursor !== undefined || end < total) {
    // Bind the offset to the ordered list. A retry or newly sealed partition can change earlier rows.
    const hash = createHash('sha256').update(JSON.stringify([runId, step]));
    for (const type of changeTypes) {
      hash.update(type);
      for (const { journal } of changes[type]) hash.update(JSON.stringify(journal));
    }
    digest = hash.digest('hex');
    if (cursor !== undefined && (expected !== digest || offset >= total)) return 'stale';
  }
  const items: FillStepChangePage['items'] = [];
  let start = 0;
  for (const type of changeTypes) {
    const from = Math.max(0, offset - start);
    const to = Math.max(0, end - start);
    for (const change of changes[type].slice(from, to)) items.push({ type, change });
    start += counts[type];
  }
  return { items, nextCursor: end < total ? `${end}:${digest}` : null };
}

function isStepRoot(plan: UnitPlanRecord, savedKeys: ReadonlySet<string>): boolean {
  // A sealed partition executes as part of its declared plugin step.
  return plan.stageId !== PLUGIN_TURN_STAGE_ID || !plan.stageUnitId.includes('#') || savedKeys.has(fillStepKey(plan.stageId, plan.stageUnitId));
}

export async function readFillRunStepChanges(
  database: FillStateSnapshotDatabase, run: RunRecord, step: string, saved: readonly FillStepDefinition[], cursor?: string, limit?: number,
) {
  const savedKeys = new Set(saved.map(definition => fillStepKey(definition.stage, definition.id)));
  const plans = await readRunPlans(database, run.runId, { history: true });
  const root = plans.reduce<UnitPlanRecord | undefined>((latest, plan) =>
    fillStepKey(plan.stageId, plan.stageUnitId) === step && isStepRoot(plan, savedKeys) && plan.generation > (latest?.generation ?? 0)
      ? plan : latest, undefined);
  if (root === undefined && !savedKeys.has(step)) return null;
  const changes: StepChanges = { created: [], updated: [], retired: [] };
  if (root !== undefined) {
    const history = await readRunStepHistory(database, run.runId, root);
    for (const { type, change } of history.changes) changes[type].push(change);
  }
  return pageStepChanges(run.runId, step, changes, cursor, limit);
}

function runSteps(input: {
  readonly run: RunRecord;
  readonly stepPlan?: readonly FillStepDefinition[];
  readonly pluginExecutors?: ReadonlyMap<string, 'agent' | 'plugin'>;
  readonly executionModel?: string;
  readonly units: Awaited<ReturnType<typeof readRunUnitHistory>>;
  readonly plans: Awaited<ReturnType<typeof readRunPlans>>;
  readonly events: Awaited<ReturnType<typeof readProgress>>;
  readonly outcomes: readonly ProducerRunOutcome[];
  readonly changes: Awaited<ReturnType<typeof readRunStepHistory>>;
  readonly questions: Awaited<ReturnType<typeof readRunQuestions>> | undefined;
  readonly retries: number;
  readonly waitSentence: (unit: Awaited<ReturnType<typeof readRunUnitHistory>>[number]) => string | undefined;
  readonly shown: (text: string) => string;
  readonly waits: ReadonlyMap<string, WaitReference | undefined>;
  readonly ownQuestions: ReadonlyMap<string, readonly AskedQuestion[]>;
  readonly waitedQuestions: (wait: WaitReference | undefined) => readonly AskedQuestion[];
}) {
  const { run, units, plans, events, outcomes, changes, retries, waitSentence, shown, waits, ownQuestions, waitedQuestions } = input;
  const definitions = new Map<string, FillStepDefinition>();
  const saved = run.admission?.steps ?? input.stepPlan ?? [];
  for (const definition of saved) {
    const key = fillStepKey(definition.stage, definition.id);
    if (definitions.has(key)) throw new Error(`Duplicate fill step ${key} in run ${run.runId}`);
    definitions.set(key, definition);
  }

  const ref = (unitId: string, generation: number) => JSON.stringify([unitId, generation]);
  const currentUnits = new Map<string, (typeof units)[number]>();
  const heldUnits = new Map(units.map(unit => [ref(unit.unitId, unit.generation), unit]));
  const results = new Map(outcomes.map(outcome => [ref(outcome.unitId, outcome.generation), outcome]));
  const inherited = new Map<string, ProducerRunOutcome>();
  for (const result of outcomes) {
    if (result.producedIn !== undefined && result.generation > (inherited.get(result.unitId)?.generation ?? 0)) inherited.set(result.unitId, result);
  }
  const rootUnits = new Map<string, string>();
  const addressedChecks = new Map<string, (typeof plans)[number]>();
  const retryWaiting = new Map<string, string>();
  const startedRetries = new Map<string, { count: number; reason: string }>();
  const plannedByGeneration = new Map<string, string>();
  for (const event of events) {
    if (event.generation === null) continue;
    const key = ref(event.unitId, event.generation);
    if (event.kind === 'unit-retried' && !retryWaiting.has(key)) retryWaiting.set(key, shown(event.summary));
    if (event.kind === 'unit-started') {
      const reason = retryWaiting.get(key);
      // The retry's scheduling and wake can both be journaled. Count the next start once.
      if (reason !== undefined) startedRetries.set(key, { count: (startedRetries.get(key)?.count ?? 0) + 1, reason });
      retryWaiting.delete(key);
    }
    if (event.kind === 'unit-planned') plannedByGeneration.set(key, shown(event.summary));
  }

  const savedKeys = new Set(definitions.keys());
  for (const plan of plans) {
    if (!isStepRoot(plan, savedKeys)) continue;
    const root = plan.stageUnitId;
    const key = fillStepKey(plan.stageId, root);
    const generationKey = ref(plan.unitId, plan.generation);
    const oldUnitId = rootUnits.get(key);
    if (oldUnitId !== undefined && oldUnitId !== plan.unitId) throw new Error(`Duplicate fill step ${key} in run ${run.runId}`);
    rootUnits.set(key, plan.unitId);
    const unit = heldUnits.get(generationKey);
    const result = results.get(generationKey);
    if (unit !== undefined && unit.generation > (currentUnits.get(key)?.generation ?? 0)) currentUnits.set(key, unit);
    if (plan.addressedCheck !== undefined) {
      if ((addressedChecks.get(key)?.generation ?? 0) <= plan.generation) addressedChecks.set(key, plan);
      continue;
    }
    if (!definitions.has(key)) {
      const separator = root.indexOf(':');
      const barrier = plan.stageId === PLUGIN_TURN_STAGE_ID && root === FINALIZE_RETIREMENTS_UNIT;
      definitions.set(key, {
        stage: plan.stageId, id: root, kind: barrier ? null : result?.kind ?? plan.scope,
        plugin: result?.plugin ?? (separator < 0 || root.startsWith('missing:') ? null : root.slice(0, separator)),
        after: barrier ? finalizeRetirementsScheduling(plan.scope).after : [],
      });
    }
  }

  for (const [key, plan] of addressedChecks) {
    const check = plan.addressedCheck!;
    const producer = definitions.get(fillStepKey(plan.stageId, check.producer));
    definitions.set(key, {
      stage: plan.stageId, id: plan.stageUnitId, kind: plan.scope, plugin: producer?.plugin ?? check.producer.split(':')[0]!,
      after: producer === undefined ? [] : [check.producer], addedCheck: { by: check.by, reason: check.reason },
    });
    for (const consumer of check.by) {
      const consumerKey = fillStepKey(plan.stageId, consumer);
      const definition = definitions.get(consumerKey);
      if (definition !== undefined) definitions.set(consumerKey, { ...definition, after: [...definition.after, plan.stageUnitId] });
    }
  }

  // Earlier runs may have only a partial plan journal. Use only the realized prerequisite references they retain.
  if (saved.length === 0) for (const [key, definition] of definitions) {
    definitions.set(key, { ...definition, after: definition.after.filter(id => definitions.has(fillStepKey(definition.stage, id))) });
  }

  const changesByStep = new Map<string, FillStep['changes']>();
  const stepsByGeneration = new Map<string, string[]>();
  const changeHistoryByUnit = new Map(changes.units.map(unit => [stepChangeUnitKey(unit), unit]));
  for (const [key, unit] of currentUnits) {
    const { keys, complete } = traceStepChangeUnits(changeHistoryByUnit, unit);
    for (const generation of keys) {
      const steps = stepsByGeneration.get(generation) ?? [];
      steps.push(key);
      stepsByGeneration.set(generation, steps);
    }
    const settled = unit.state === 'published' || unit.state === 'stale';
    changesByStep.set(key, { availability: settled && complete ? 'complete' : 'unavailable', created: [], updated: [], retired: [] });
  }
  for (const { change, type } of changes.changes) {
    for (const key of stepsByGeneration.get(ref(change.journal.unitId, change.journal.generation)) ?? []) {
      const held = changesByStep.get(key)!;
      held[type].push(change);
      if (held.availability === 'unavailable') held.availability = 'partial';
    }
  }
  const questionsByStep = new Map<string, AskedQuestion[]>();
  for (const [generation, keys] of stepsByGeneration) for (const key of keys) {
    const held = questionsByStep.get(key) ?? [];
    held.push(...(ownQuestions.get(generation) ?? []));
    questionsByStep.set(key, held);
  }
  const failureEvents = new Map<string, (typeof events)[number]>();
  for (const event of events) if (event.generation !== null && (event.kind === 'unit-failed' || event.kind === 'unit-blocked')) failureEvents.set(ref(event.unitId, event.generation), event);
  const observations = new Map<string, FillStepObservation>();
  for (const [key, definition] of definitions) {
    const unitId = rootUnits.get(key) ?? unitIdFor(definition.stage, definition.id);
    const unit = currentUnits.get(key);
    if (unit === undefined) {
      // An inherited producer is recorded by its outcome even when the run owns no generation of the unit.
      const reused = inherited.get(unitId);
      if (reused?.producedIn !== undefined) {
        const outcome = completedStepOutcome(reused);
        observations.set(key, {
          state: 'settled', outcome,
          ...(reused.reason === undefined ? {} : { checkResult: { reason: shown(reused.reason) } }),
          reuse: { runId: reused.producedIn, generation: reused.generation, outcome },
          wait: null, changes: { availability: 'unavailable', counts: { created: 0, updated: 0, retired: 0 }, created: [], updated: [], retired: [] }, attempt: 0, attemptReason: null,
        });
      }
      continue;
    }
    const generationKey = ref(unitId, unit.generation);
    const result = results.get(generationKey);
    const state = stepState(unit.state);
    const wait = state === 'waiting' ? { reason: waitSentence(unit) ?? 'Waiting for a required input.' }
      : unit.state === 'skipped' && unit.context.skippedBecause != null ? { reason: shown(unit.context.skippedBecause) } : null;
    const retry = startedRetries.get(generationKey);
    // The unit counter also advances when a split parent resumes. A public attempt counts a start plus actual retries.
    const attempt = Math.min(unit.context.attempt, 1 + (retry?.count ?? 0));
    const checkPlan = addressedChecks.get(key);
    const check = checkPlan?.addressedCheck;
    const attemptReason = retryWaiting.get(generationKey) ?? retry?.reason
      ?? check?.reason
      ?? (unit.generation > 1 ? plannedByGeneration.get(generationKey) ?? 'A new generation was planned.' : null);
    const heldWait = waits.get(`${unitId}@${unit.generation}`);
    const openQuestions = [...new Map([...(questionsByStep.get(key) ?? []), ...waitedQuestions(heldWait)].filter(question => question.answer === null)
      .map(question => [question.uid, { id: question.uid, quote: question.text, address: `/e/${encodeURIComponent(question.kind)}/${encodeURIComponent(question.uid)}` }])).values()];
    const outcome = stepOutcome(unit, result, openQuestions.length > 0);
    const failureEvent = failureEvents.get(generationKey);
    const reason = result?.reason ?? failureEvent?.summary ?? waitSentence(unit) ?? 'The step failed without a recorded cause.';
    const exhaustedReason = unit.state === 'failed' && unit.context.retriesLeft === 0 && attempt >= retries + 1 ? reason : undefined;
    const stopRepeatReason = check?.stopReason ?? exhaustedReason;
    observations.set(key, {
      state, wait, attemptReason, attempt, reuse: null, unitId, generation: unit.generation,
      ...(stopRepeatReason === undefined ? {} : { stopRepeatReason: shown(stopRepeatReason) }),
      ...(openQuestions.length === 0 ? {} : { questions: openQuestions }),
      ...(outcome === fillStepOutcome.enum.failure ? { failure: {
        reason: shown(reason),
        details: [reason, failureEvent?.summary, waitSentence(unit)].filter((value, index, all): value is string => value !== undefined && all.indexOf(value) === index).map(shown).join('\n'),
      } } : {}),
      ...(checkPlan !== undefined ? {
        ...(result === undefined ? {} : { checkResult: { scope: checkPlan.scope, ...(result.reason === undefined ? {} : { reason: shown(result.reason) }) } }),
      } : {
        ...(result === undefined || outcome === fillStepOutcome.enum.failure ? {} : { checkResult: {
          scope: shown(unit.scopeKey),
          ...(result.reason === undefined ? {} : { reason: shown(result.reason) }),
        } }),
      }),
      outcome,
      changes: (() => {
        const history = changesByStep.get(key)!;
        const counts = countStepChanges(history);
        if (history.availability === 'unavailable') return { ...history, counts };
        const page = pageStepChanges(run.runId, key, history);
        if (page === 'stale') throw new Error('A first step change page cannot have a stale cursor');
        const { items, nextCursor } = page;
        const preview: StepChanges = { created: [], updated: [], retired: [] };
        for (const { type, change } of items) preview[type].push(change);
        return { availability: history.availability, counts, ...preview, items, ...(nextCursor === null ? {} : { nextCursor }) };
      })(),
    });
  }
  const initialKeys = new Set(saved.map(step => fillStepKey(step.stage, step.id)));
  const added = [...plans].sort((a, b) => a.plannedAt - b.plannedAt || a.stagePosition - b.stagePosition || a.planPosition - b.planPosition || byCodePoint(a.stageUnitId, b.stageUnitId))
    .flatMap(plan => {
      const key = fillStepKey(plan.stageId, plan.stageUnitId);
      const definition = definitions.get(key);
      if (definition === undefined || initialKeys.has(key)) return [];
      initialKeys.add(key);
      return [definition];
    });
  return projectFillSteps([...definitions.values()], retries + 1, observations, isFinalRunPhase(runPhaseOf(run.state)), undefined, saved, added).map(step => {
    const executorType: FillStep['executorType'] = step.plugin === null ? 'engine' : input.pluginExecutors?.get(step.plugin) ?? null;
    const model = executorType === 'agent' && step.reuse === null ? run.admission === undefined ? input.executionModel : run.admission.executor.model : null;
    return { ...step, executorType, ...(model == null ? {} : { model }) };
  });
}

function stepState(state: UnitState): FillStep['state'] {
  if (isFinalUnitState(state)) return 'settled';
  if (state === 'running' || state === 'waiting_children' || state === 'retry_wait') return 'running';
  if (state === 'ready') return 'ready';
  return state === 'planned' ? 'pending' : 'waiting';
}
