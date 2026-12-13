/** Meters ACP reports and publishes coalesced, replaceable snapshots of each prompt turn. */
import type { AcpModelState, AcpPromptResult, AcpUpdate, AcpUsageAccounting, AcpUsageReport } from './acp.js';
import type { AgentUsageAmount, AgentUsageRecord, AgentUsageSession, AgentUsageStopScope } from '../graph/agent-usage.js';
import type { PluginBounds } from '../product/manifest/kinds.js';
import { byCodePoint } from '../model/order.js';
import { withSpanSync } from '../obs/trace.js';

/** The site every message and span of this module names. */
const WHERE = import.meta.path;

/** The meters this process made, so a turn's spans are told apart across attempts and units. */
let meterSeq = 0;

/** One bound crossed, as the caller ends the unit with it. */
export interface AgentUsageStop {
  readonly scope: AgentUsageStopScope;
  readonly bound: 'tokens' | 'cost';
  /** What was spent when the bound was crossed: tokens, or the amount in `currency`. */
  readonly spent: number;
  readonly limit: number;
  /** The currency of a cost bound, and null for a token bound. */
  readonly currency: string | null;
  /** The unit whose run stopped, and its plugin. */
  readonly unit: string;
  readonly plugin: string;
  /**
   * Whether the bound was reached by the tokens estimated from the turn's streamed text, before the agent reported the
   * turn's usage: the tally is the stream's own, and the run says so.
   */
  readonly estimated?: true;
  /** The words a person reads: the file and site, the unit, what was spent and the bound. */
  readonly message: string;
}

/**
 * New tokens counted by a plugin's manifest bound and, when confirmed, by the run's soft pause.
 */
export function cappedTokensOf(tokens: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedWriteTokens: number }): number {
  return tokens.inputTokens + tokens.outputTokens + tokens.cachedWriteTokens;
}

/** Only provider-confirmed rows count toward the soft pause, including when the run resumes. */
export function reportedNewTokens(rows: readonly AgentUsageRecord[]): { tokens: number; reported: boolean } {
  let tokens = 0;
  let reported = false;
  for (const row of rows) {
    if (!row.reported || row.estimate === true) continue;
    tokens += cappedTokensOf(row);
    reported = true;
  }
  return { tokens, reported };
}

/** The most a token bound may be reached before the agent is told to finish: four fifths (owner's decision, 2026-11-15). */
export const WRAP_AT = 0.8;

/**
 * The most one agent unit may spend of the run's cap (madarch-hud54): its share is the cap divided between the planned
 * agent units, and never by more than four. Four is the divisor the observed profile asks for — one unit spent 949,604
 * tokens of a 600,000-token cap on 52 calls — and a cap for four units leaves three quarters for the rest; a plan of one
 * agent unit has nothing to share, and a plan of two shares the cap in half. Undefined when the cap has nothing to share.
 */
export function unitTokenShareOf(runCap: number, agentUnits: number): number | undefined {
  if (agentUnits <= 1) return undefined;
  return Math.max(1, Math.floor(runCap / Math.min(4, agentUnits)));
}

/** The difference a cumulative reading adds, taking a reading that fell below the last as a restarted total. */
function incrementOf(current: number, last: number | undefined): number {
  if (last === undefined || current < last) return current;
  return current - last;
}

/** Keep cache buckets exclusive and take the delta only for cumulative adapter totals. */
function usageIncrement(baseline: Partial<TokenCounts>, usage: AcpUsageReport, accounting?: AcpUsageAccounting): TokenCounts | undefined {
  const counts = emptyCounts();
  let reported = false;
  for (const field of tokenFields) {
    const value = usage[field];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${WHERE}:60: invalid ACP ${field} count ${JSON.stringify(value)}`);
    }
    reported = true;
    if (accounting?.tokens === 'delta') counts[field] = value;
    else {
      counts[field] = incrementOf(value, baseline[field]);
      baseline[field] = value;
    }
  }
  if (!reported) return undefined;
  const cache = accounting?.cacheInInput;
  const cached = (cache === 'both' || cache === 'read' ? counts.cachedReadTokens : 0)
    + (cache === 'both' || cache === 'write' ? counts.cachedWriteTokens : 0);
  counts.inputTokens = Math.max(0, counts.inputTokens - cached);
  if (usage.totalTokens === undefined) counts.totalTokens = cappedTokensOf(counts) + counts.cachedReadTokens;
  return counts;
}

/** A number with its thousands separated, for the words of a stop. */
function tokensText(tokens: number): string {
  return tokens.toLocaleString('en-US');
}

/** The amounts of one row, in code point order of their currency. */
function sortedAmounts(cost: ReadonlyMap<string, number>): AgentUsageAmount[] {
  return [...cost.entries()].map(([currency, amount]) => ({ amount: Number(amount.toFixed(6)), currency }))
    .sort((left, right) => byCodePoint(left.currency, right.currency));
}

/**
 * The explicit token cap shared by all plugin runs in a fill. It counts the run's new tokens — input, output and cache
 * writes, as `cappedTokensOf` reads a report — and provisionally counts the material a turn streams or reads until a
 * usage report replaces that estimate. A cache read is the context the provider re-sent, not new work, and a cap that
 * counted it would stop a run on the size of the conversation rather than on what the run added (owner's decision,
 * 2026-12-12, ALX-3855).
 */
export class AgentRunBudget {
  /** The tokens the run spent so far, as the meters reported them. */
  #tokens = 0;
  readonly #limit: number | undefined;

  constructor(options: { readonly tokens?: number } = {}) {
    if (options.tokens !== undefined && (!Number.isInteger(options.tokens) || options.tokens < 1)) {
      throw new Error(`${WHERE}:69: AgentRunBudget: a token bound is a whole number of 1 or more, not ${JSON.stringify(options.tokens)}`);
    }
    this.#limit = options.tokens;
  }

  /** The tokens the run spent so far, as a token cap counts them. */
  get tokens(): number {
    return this.#tokens;
  }

  /**
   * Takes back tokens a live estimate charged before the turn's own usage report corrected it: the estimate is the
   * stream's provisional count, and only the report (or the estimate, when no report comes) is the spend.
   */
  adjust(tokens: number): void {
    this.#tokens = Math.max(0, this.#tokens + tokens);
  }

  /** The cap the fill was pressed with, when it was pressed with one. */
  get limit(): number | undefined {
    return this.#limit;
  }

  /**
   * Takes the run's recorded spend as this budget's own count before anything of this process spends: the cap is the
   * run's, not one process's, so a resume (or the run's next job attempt) starts from what the store already holds for the
   * run instead of paying the whole cap again (ALX-3695).
   */
  restore(tokens: number): void {
    if (!Number.isSafeInteger(tokens) || tokens < 0) {
      throw new Error(`${WHERE}:141: AgentRunBudget: a recorded spend is a whole number of 0 or more, not ${JSON.stringify(tokens)}`);
    }
    this.#tokens = tokens;
  }

  /** Spends one increment, and answers the bound it crossed, if it crossed one. */
  spend(tokens: number): { readonly bound: 'tokens'; readonly spent: number; readonly limit: number; readonly currency: null } | undefined {
    if (tokens > 0) this.#tokens += tokens;
    const limit = this.#limit;
    if (limit !== undefined && this.#tokens > limit) return { bound: 'tokens', spent: this.#tokens, limit, currency: null };
    return undefined;
  }
}

/** The part of a session a metered turn needs: one prompt, its updates and the caller's signal. */
interface MeterableSession {
  prompt(text: string, options?: { onUpdate?: (update: AcpUpdate) => void; signal?: AbortSignal }): Promise<AcpPromptResult>;
  /**
   * The session's latest cumulative report, when the session can state one: a cancelled turn's own report may land after
   * the cancel, and the run's spend must keep it (review ALX-2214).
   */
  usage?(): AcpUsageReport;
}

const LATE_USAGE_WAIT_MS = 2_000;
const LATE_USAGE_STEP_MS = 50;

interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  cachedWriteTokens: number;
  cachedReadTokens: number;
  totalTokens: number;
}

const tokenFields = ['inputTokens', 'outputTokens', 'cachedWriteTokens', 'cachedReadTokens', 'totalTokens'] as const;
function emptyCounts(): TokenCounts {
  return { inputTokens: 0, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 0 };
}

interface SessionBaseline {
  readonly tokens: Partial<TokenCounts>;
  readonly cost: Map<string, number>;
}

function newBaseline(saved?: AgentUsageSession): SessionBaseline {
  return { tokens: { ...saved?.tokens }, cost: new Map(saved?.costs.map(({ currency, amount }) => [currency, amount])) };
}

function priorSession(rows: readonly AgentUsageRecord[], sessionId: string): AgentUsageSession | undefined {
  const newer = (left: AgentUsageRecord, right: AgentUsageRecord): number =>
    (left.generation ?? 0) - (right.generation ?? 0) || (left.attempt ?? 0) - (right.attempt ?? 0) ||
    (left.turn ?? 0) - (right.turn ?? 0);
  let latest: AgentUsageRecord | undefined;
  for (const row of rows) {
    if (row.acpSession?.id === sessionId && (latest === undefined || newer(row, latest) > 0)) latest = row;
  }
  return latest?.acpSession;
}

interface Turn {
  readonly id: number;
  readonly kind: string;
  readonly field: string;
  readonly model: AcpModelState;
  readonly baseline: SessionBaseline;
  readonly sessionId: string | undefined;
  readonly spend: TokenCounts;
  readonly cost: Map<string, number>;
  context?: { readonly used: number; readonly size: number };
  /** The code points the turn streamed, and the tokens they were estimated at. */
  streamed: number;
  streamedEstimate: number;
  /** Every token this turn was estimated to spend before its report: the stream's text and each request's context. */
  estimated: number;
  reported: boolean;
  final: boolean;
  stop?: AgentUsageStop;
  overrun?: { readonly limit: number; readonly estimateAtStop: number; readonly reported: number };
  runEstimateAtStop?: number;
}

export interface AgentMeterOptions {
  /** The fill run the spend belongs to, as its trace names it. */
  readonly run: string;
  /** The plugin run's unit id. */
  readonly unit: string;
  readonly plugin: string;
  readonly pluginVersion: string;
  /** The kind the unit fills, until a turn names another (a whole-graph plugin answers several in one unit). */
  readonly kind: string;
  /** The bounds the product's manifest declares for one run of this plugin. */
  readonly bounds?: PluginBounds;
  /** The counter the whole fill run is held to, shared by the run's plugin meters. */
  readonly budget?: AgentRunBudget;
  /** This unit's share of that run cap. Spend includes cache reads and earlier attempts. */
  readonly unitTokenShare?: number;
  readonly generation?: number;
  readonly attempt?: number;
  /** Publishes the newest snapshot of each changed turn under the attempt's authority. */
  readonly save?: (rows: readonly AgentUsageRecord[]) => Promise<void> | void;
  /** Confirmed new tokens for the run's soft pause. Estimates only reach the hard bounds. */
  readonly onReportedNewTokens?: (tokens: number) => void | Promise<void>;
  /** Persist a run-cap overrun before this turn can finish. Only a cancelled turn requires a hard-cap pause. */
  readonly onOverrun?: (overrun: { readonly limit: number; readonly estimateAtStop: number; readonly reported: number }, afterCancellation: boolean) => Promise<void>;
  /** Spend already durable from earlier attempts, used for the plugin's own bounds. */
  readonly adopted?: readonly AgentUsageRecord[];
}

/** The fields one prompt turn is metered into. */
export interface MeterTurnOptions {
  /** The kind the turn works on; the meter's own kind when it is left out. */
  readonly kind?: string;
  /** The field the turn was asked to fill; `''` is the unit's work in the kind as a whole. */
  readonly field?: string;
  /** The model the session uses, as the adapter names it; null when it names none. */
  readonly model?: AcpModelState | string | null;
  readonly accounting?: AcpUsageAccounting;
  /** Retains the cumulative baseline when a replacement connection loads the same session. */
  readonly sessionIdentity?: object;
  readonly sessionId?: string;
  /** Seed the raw counters from durable rows when ACP loaded that session. */
  readonly resumedSession?: boolean;
}

/**
 * The meter of one plugin run: created per unit, told each prompt turn and each `session/update` the turn streams, and
 * asked whether a bound was crossed. `meterSessionUpdate` is the one function the agent part calls per session update;
 * `beginTurn` names what the turn is filling, and `endTurn` counts the turn's report and writes the spend.
 */
export class AgentMeter {
  readonly #options: AgentMeterOptions;
  readonly #prior: readonly AgentUsageRecord[];
  readonly #settled: AgentUsageRecord[] = [];
  readonly #tokens = emptyCounts();
  readonly #cost = new Map<string, number>();
  readonly #sessions = new WeakMap<object, SessionBaseline>();
  readonly #manualBaseline = newBaseline();
  #manualTurn: Turn | undefined;
  #context: { readonly used: number; readonly size: number } | undefined;
  /** The tokens madarch's own tool answers put in the turn since the last charge, and never yet counted as spend. */
  #answerTokens = 0;
  /**
   * The new tokens the run's bounds count: what reports state as input, output and cache writes, plus the estimate of a
   * turn still in flight. Cache reads stay in `#tokens` for the reader and count toward no bound.
   */
  #counted = 0;
  #stop: AgentUsageStop | undefined;
  #wrap: string | undefined;
  readonly #id = `${String(process.pid)}.${String(++meterSeq)}`;
  #turns = 0;
  readonly #pending = new Map<number, Turn>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #publishing: Promise<void> | undefined;
  #failure: { readonly error: unknown } | undefined;

  constructor(options: AgentMeterOptions) {
    if ([options.run, options.unit, options.plugin, options.kind].some(value => value.trim() === '')) {
      throw new Error(`${WHERE}:234: a meter requires a run, unit, plugin and kind (${JSON.stringify([options.run, options.unit, options.plugin, options.kind])})`);
    }
    this.#options = options;
    this.#prior = options.adopted ?? [];
    for (const record of this.#prior) {
      for (const field of tokenFields) this.#tokens[field] += record[field];
      // A retry continues the unit the earlier attempt spent on: only a report is spend, and an unfinished estimate of
      // the attempt that died is worth nothing.
      if (record.reported) this.#counted += cappedTokensOf(record);
      for (const amount of record.costs ?? (record.cost === null ? [] : [record.cost])) this.#addCost(amount, this.#cost);
    }
  }

  beginTurn(options: MeterTurnOptions = {}): void {
    this.#manualTurn = this.#begin(options, this.#manualBaseline);
  }

  #begin(options: MeterTurnOptions, baseline: SessionBaseline): Turn {
    // A turn starts with no answer of the last one pending: bytes an answer of a finished turn added are that turn's
    // context, and charging them here would count the previous turn's reads against this one's share (review ALX-3897).
    this.#answerTokens = 0;
    const model = typeof options.model === 'object' && options.model !== null ? options.model
      : { effective: options.model ?? null, confirmed: null, requested: null, reported: null };
    return {
      id: ++this.#turns, kind: options.kind ?? this.#options.kind, field: options.field ?? '',
      model, baseline, sessionId: options.sessionId, spend: emptyCounts(), cost: new Map(), streamed: 0, streamedEstimate: 0,
      estimated: 0, reported: false, final: false,
    };
  }

  /**
   * One tool answer madarch itself served, sized in bytes: it is new material the agent reads, so it is counted once, at
   * the tokens it takes to read, and never as the whole conversation a later request re-sends (owner's decision,
   * 2026-12-12, ALX-3855). It is the live signal a provider that reports its usage only when the turn ends gives us.
   */
  meterToolAnswer(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) this.#answerTokens += Math.ceil(bytes / 4);
  }

  meterSessionUpdate(update: AcpUpdate): AgentUsageStop | undefined {
    this.#manualTurn ??= this.#begin({}, this.#manualBaseline);
    return this.#update(this.#manualTurn, update);
  }

  #update(turn: Turn, update: AcpUpdate): AgentUsageStop | undefined {
    if (turn.final) return this.#stop;
    if (update.kind === 'usage' && update.contextUsed !== undefined && update.contextSize !== undefined) {
      this.#context = turn.context = { used: update.contextUsed, size: update.contextSize };
    }
    // What madarch's own answers added since the last update is new material, and it is charged once: a tool call that
    // re-sends the whole conversation is the provider's cache to bill, not evidence that the run spent the cap.
    if (this.#answerTokens > 0) {
      const read = this.#answerTokens;
      this.#answerTokens = 0;
      turn.estimated += read;
      this.#add(turn, { ...emptyCounts(), inputTokens: read, totalTokens: read }, true);
      this.#schedule(turn);
    }
    if ((update.kind === 'message' || update.kind === 'thought') && typeof update.text === 'string' && update.text !== '') {
      for (const _point of update.text) turn.streamed += 1;
      const estimate = Math.ceil(turn.streamed / 4);
      const delta = estimate - turn.streamedEstimate;
      if (delta > 0) {
        turn.streamedEstimate = estimate;
        turn.estimated += delta;
        this.#add(turn, { ...emptyCounts(), inputTokens: delta, totalTokens: delta }, true);
        this.#schedule(turn);
      }
    }
    if (update.kind === 'usage' && update.cost !== undefined) {
      const { amount, currency } = update.cost;
      const last = turn.baseline.cost.get(currency);
      turn.baseline.cost.set(currency, amount);
      const delta = { currency, amount: incrementOf(amount, last) };
      this.#addCost(delta, turn.cost);
      this.#addCost(delta, this.#cost);
      this.#checkBounds(turn);
      if (last !== amount) this.#schedule(turn);
    }
    return this.#stop;
  }

  async endTurn(result: { readonly usage?: AcpUsageReport }, accounting?: AcpUsageAccounting): Promise<AgentUsageStop | undefined> {
    const turn = this.#manualTurn ?? this.#begin({}, this.#manualBaseline);
    this.#manualTurn = undefined;
    return await this.#end(turn, result.usage, accounting);
  }

  async #end(turn: Turn, usage?: AcpUsageReport, accounting?: AcpUsageAccounting, afterCancellation = false): Promise<AgentUsageStop | undefined> {
    const normalized = usage === undefined ? undefined : usageIncrement(turn.baseline.tokens, usage, accounting);
    if (normalized !== undefined) {
      const liveEstimate = this.#counted;
      const runEstimateAtStop = turn.runEstimateAtStop ?? this.#options.budget?.tokens;
      const budgetBeforeReport = this.#options.budget?.tokens ?? 0;
      this.#tokens.inputTokens -= turn.estimated;
      this.#tokens.totalTokens -= turn.estimated;
      turn.spend.inputTokens -= turn.estimated;
      turn.spend.totalTokens -= turn.estimated;
      this.#counted -= turn.estimated;
      this.#options.budget?.adjust(-turn.estimated);
      turn.estimated = 0;
      turn.reported = true;
      const estimatedStop = turn.stop?.scope === 'unit' && turn.stop.estimated === true ? turn.stop : undefined;
      this.#add(turn, normalized);
      if (estimatedStop !== undefined) {
        // Cancel was already sent. Keep its cause and state the corrected spend even if it fell below the share.
        turn.stop = this.#stop = this.#unitStop(estimatedStop.limit, turn.kind, false, estimatedStop.spent);
      } else if (turn.stop?.scope === 'unit') {
        const message = `${turn.stop.message} The live estimate was ${tokensText(liveEstimate)} tokens. The provider reported the overrun after the prompt ended.`;
        turn.stop = this.#stop = { ...turn.stop, message };
      }
      const budget = this.#options.budget;
      if (budget?.limit !== undefined && budget.tokens > budget.limit) {
        const estimateAtStop = runEstimateAtStop ?? budgetBeforeReport;
        turn.overrun = { limit: budget.limit, estimateAtStop, reported: budget.tokens };
        const stop = turn.stop ?? this.#stopOf('run', { bound: 'tokens', spent: budget.tokens, limit: budget.limit, currency: null });
        const message = `${stop.message} Run new-token overrun: cap ${tokensText(budget.limit)}, estimate at stop ${tokensText(estimateAtStop)}, reported new tokens ${tokensText(budget.tokens)}.`;
        turn.stop = this.#stop = { ...stop, message };
      }
    }
    turn.final = true;
    const record = this.#record(turn);
    this.#settled.push(record);
    this.#writeSpan(turn, record, afterCancellation);
    if (this.#options.save !== undefined) this.#pending.set(turn.id, turn);
    await this.flush();
    if (normalized !== undefined) await this.#options.onReportedNewTokens?.(cappedTokensOf(normalized));
    if (turn.overrun !== undefined) await this.#options.onOverrun?.(turn.overrun, afterCancellation);
    return this.#stop;
  }

  stop(): AgentUsageStop | undefined {
    return this.#stop;
  }

  context(): { readonly used: number; readonly size: number } | undefined {
    return this.#context;
  }

  rows(): AgentUsageRecord[] {
    return [...this.#prior, ...this.#settled];
  }

  #record(turn: Turn): AgentUsageRecord {
    const costs = sortedAmounts(turn.cost);
    return {
      run: this.#options.run, unit: this.#options.unit, plugin: this.#options.plugin,
      pluginVersion: this.#options.pluginVersion, kind: turn.kind, field: turn.field,
      model: turn.model.effective, modelRequested: turn.model.requested,
      modelConfirmed: turn.model.confirmed, modelReported: turn.model.reported,
      generation: this.#options.generation ?? 1, attempt: this.#options.attempt ?? 1, turn: turn.id,
      ...turn.spend, cost: costs.length === 1 ? costs[0]! : null, costs,
      turns: turn.final ? 1 : 0, reported: turn.reported,
      stopped: turn.stop?.bound ?? null, stoppedScope: turn.stop?.scope ?? null,
      estimate: turn.estimated > 0, final: turn.final, updatedAt: new Date().toISOString(),
      ...(turn.sessionId === undefined ? {} : { acpSession: {
        id: turn.sessionId, tokens: { ...turn.baseline.tokens }, costs: sortedAmounts(turn.baseline.cost),
      } }),
    };
  }

  spent(): { readonly tokens: number; readonly cost: readonly AgentUsageAmount[] } & TokenCounts {
    return { tokens: cappedTokensOf(this.#tokens), ...this.#tokens, cost: sortedAmounts(this.#cost) };
  }

  #addCost(amount: AgentUsageAmount, cost: Map<string, number>): void {
    cost.set(amount.currency, (cost.get(amount.currency) ?? 0) + amount.amount);
  }

  /**
   * The words the agent reads once a token bound is four fifths spent, so it finishes with what it has (owner's
   * decision, 2026-11-15): with its next prompt and with every tool answer it reads. Undefined before that and after a
   * stop.
   */
  wrapNotice(): string | undefined {
    if (this.#stop === undefined) this.#maybeWrap(this.#counted, this.#options.bounds?.tokens);
    return this.#wrap;
  }

  /**
   * The bound this run has already spent past, if it has: no prompt is asked under it (owner's decision, 2026-11-15).
   * The shared budget includes what other plugin runs spent, so it is read first.
   */
  overBudget(): AgentUsageStop | undefined {
    if (this.#stop !== undefined) return this.#stop;
    const budget = this.#options.budget;
    if (budget?.limit !== undefined && budget.tokens > budget.limit) {
      return this.#stopOf('run', { bound: 'tokens', spent: budget.tokens, limit: budget.limit, currency: null });
    }
    const share = this.#options.unitTokenShare;
    if (share !== undefined && this.#counted >= share) return this.#unitStop(share, this.#options.kind);
    const bounds = this.#options.bounds;
    if (bounds?.tokens !== undefined && this.#counted > bounds.tokens) {
      return this.#stopOf('plugin', { bound: 'tokens', spent: this.#counted, limit: bounds.tokens, currency: null });
    }
    return undefined;
  }

  /**
   * One prompt turn of a session, metered: the updates go through `meterSessionUpdate`, the answer through `endTurn`,
   * and a bound the updates cross cancels the turn at once — the ACP cancel and the answer as cancelled, exactly as the
   * caller's own signal does (`src/fill/acp.ts`). The turn's own answer may cross a bound too; then it has already
   * ended, and the stop is the caller's to end the unit with.
   */
  async runTurn(session: MeterableSession, prompt: string, options: MeterTurnOptions & { readonly signal?: AbortSignal } = {}): Promise<{ readonly result: AcpPromptResult; readonly stop: AgentUsageStop | undefined }> {
    const identity = options.sessionIdentity ?? session;
    let baseline = this.#sessions.get(identity);
    if (baseline === undefined) {
      const saved = options.resumedSession === true && options.sessionId !== undefined
        ? priorSession(this.#prior, options.sessionId) : undefined;
      baseline = newBaseline(saved);
      this.#sessions.set(identity, baseline);
    }
    const turn = this.#begin(options, baseline);
    const controller = new AbortController();
    const signal = options.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, options.signal]);
    const onUpdate = (update: AcpUpdate): void => {
      if (this.#update(turn, update) !== undefined && !controller.signal.aborted) controller.abort();
    };
    let result: AcpPromptResult;
    const started = !signal.aborted;
    try {
      result = await session.prompt(prompt, { onUpdate, signal });
    } catch (error) {
      try {
        await this.#end(turn, undefined, options.accounting);
      } catch (publicationError) {
        throw new AggregateError([error, publicationError],
          `${WHERE}:394: prompt and usage publication failed for ${this.#options.run}/${this.#options.unit}/${turn.id}`);
      }
      throw error;
    }
    const { usageAfterCancel, ...answer } = result;
    if (started && answer.usage === undefined && answer.stopReason === 'cancelled') {
      const usage = await this.#lateUsage(session, usageAfterCancel);
      if (usage !== undefined) answer.usage = usage;
    }
    const stop = await this.#end(turn, answer.usage, options.accounting, answer.stopReason === 'cancelled');
    return { result: answer, stop };
  }

  /** Wait for a cancelled prompt's report before the bridge closes the connection. */
  async #lateUsage(session: MeterableSession, pending: AcpPromptResult['usageAfterCancel']): Promise<AcpUsageReport | undefined> {
    if (pending !== undefined) {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          pending,
          new Promise<undefined>((resolve) => { deadline = setTimeout(() => resolve(undefined), 1_000); }),
        ]);
      } finally {
        clearTimeout(deadline);
      }
    }
    if (session.usage === undefined) return undefined;
    const before = session.usage();
    for (let waited = 0; waited < LATE_USAGE_WAIT_MS; waited += LATE_USAGE_STEP_MS) {
      await Bun.sleep(LATE_USAGE_STEP_MS);
      const now = session.usage();
      if (tokenFields.some(field => now[field] !== before[field])) return now;
    }
    return undefined;
  }

  /** Keep one unpublished snapshot per turn, and at most one graph publication in flight per unit. */
  #schedule(turn: Turn): void {
    if (this.#options.save === undefined || this.#failure !== undefined) return;
    this.#pending.set(turn.id, turn);
    this.#schedulePublication();
  }

  #schedulePublication(): void {
    if (this.#timer !== undefined || this.#publishing !== undefined || this.#pending.size === 0 || this.#failure !== undefined) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#publishPending().then(() => this.#schedulePublication());
    }, 1_000);
  }

  async #publishPending(): Promise<void> {
    if (this.#publishing === undefined && this.#pending.size > 0 && this.#failure === undefined) {
      const save = this.#options.save!;
      const batch = [...this.#pending.values()].map(turn => this.#record(turn));
      this.#pending.clear();
      this.#publishing = Promise.resolve().then(() => save(batch)).catch((error: unknown) => {
        this.#failure = { error };
      }).finally(() => { this.#publishing = undefined; });
    }
    await this.#publishing;
  }

  async flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    while (this.#failure === undefined && (this.#pending.size > 0 || this.#publishing !== undefined)) {
      await this.#publishPending();
    }
    if (this.#failure !== undefined) throw this.#failure.error;
  }

  #add(turn: Turn, tokens: TokenCounts, estimated = false): void {
    for (const field of tokenFields) {
      this.#tokens[field] += tokens[field];
      turn.spend[field] += tokens[field];
    }
    // A bound counts new tokens: a report's input, output and cache writes, or the estimate of a turn in flight until
    // its report replaces it.
    const counted = estimated ? tokens.totalTokens : cappedTokensOf(tokens);
    this.#counted += counted;
    // A late report still spends against the shared cap after the turn has been stopped.
    this.#checkBounds(turn, this.#options.budget?.spend(counted), estimated);
  }

  #checkBounds(turn: Turn, shared?: { readonly bound: 'tokens'; readonly spent: number; readonly limit: number; readonly currency: null }, estimated = false): void {
    if (this.#stop !== undefined) return;
    const share = this.#options.unitTokenShare;
    if (share !== undefined && this.#counted >= share) {
      turn.stop = this.#stop = this.#unitStop(share, turn.kind, estimated);
      turn.runEstimateAtStop = this.#options.budget?.tokens;
      return;
    }
    if (shared !== undefined) {
      turn.stop = this.#stop = this.#stopOf('run', shared, estimated, turn.kind);
      turn.runEstimateAtStop = shared.spent;
      return;
    }
    const spent = this.#counted;
    const bounds = this.#options.bounds;
    if (bounds?.tokens !== undefined && spent > bounds.tokens) {
      turn.stop = this.#stop = this.#stopOf('plugin', { bound: 'tokens', spent, limit: bounds.tokens, currency: null }, estimated, turn.kind);
      return;
    }
    this.#maybeWrap(spent, bounds?.tokens);
    if (bounds?.cost !== undefined) {
      const limit = bounds.cost;
      const amount = this.#cost.get(limit.currency);
      if (amount !== undefined && amount > limit.amount) {
        turn.stop = this.#stop = this.#stopOf('plugin', { bound: 'cost', spent: amount, limit: limit.amount, currency: limit.currency }, false, turn.kind);
      }
    }
  }

  /**
   * States the wrap notice once a token bound is four fifths spent: the agent reads it with its next tool answer and
   * finishes with what it has. Name the nearest of the unit share, the run cap and the plugin bound.
   */
  #maybeWrap(spent: number, pluginBound: number | undefined): void {
    if (this.#wrap !== undefined) return;
    const budget = this.#options.budget;
    const share = this.#options.unitTokenShare;
    const limits = [
      ...(budget?.limit === undefined ? [] : [{ spent: budget.tokens, limit: budget.limit, words: `the fill run's ${tokensText(budget.limit)}-token cap`, scope: 'run' }]),
      ...(share === undefined ? [] : [{ spent: this.#counted, limit: share, words: `this unit's ${tokensText(share)}-token share`, scope: 'unit' }]),
      ...(pluginBound === undefined ? [] : [{ spent, limit: pluginBound, words: `the plugin's ${tokensText(pluginBound)}-token bound`, scope: 'plugin' }]),
    ];
    const nearest = limits.sort((left, right) => right.spent / right.limit - left.spent / left.limit)[0];
    if (nearest === undefined || nearest.spent < nearest.limit * WRAP_AT) return;
    const percent = Math.floor((nearest.spent / nearest.limit) * 100);
    const action = nearest.scope === 'unit' ? this.#submitNow()
      : 'Finish with what you have: state every entity and relation you have already established, with its evidence, and end your answer now.';
    this.#wrap = `You have spent ${tokensText(nearest.spent)} tokens of ${nearest.words} (${String(percent)}%). ${action}`;
  }

  /**
   * What a unit told it is spending its share should do instead of reading on: submit what it has, or state the gap with
   * the commands this fill granted. The bundled agent's commands are named; any other agent plugin is not told to run a
   * command it may not hold.
   */
  #submitNow(): string {
    return this.#options.plugin === 'agent-fill'
      ? 'Submit a supported batch now, or open a question on the nearest relevant entity if the evidence is incomplete. Then call madarch fill unit finish --stdin.'
      : 'Submit the facts your evidence supports now, with the commands this fill granted, or report the problem that keeps you from it, and end your answer.';
  }

  /**
   * The tokens this turn was estimated to spend, or how its spend counts once a provider reported it.
   */
  #estimateBasis(estimated: boolean): string {
    return estimated ? 'estimated from the streamed text and the answers madarch served, before the turn reported its usage'
      : 'input, output and cache writes; cache reads are not counted';
  }

  #unitStop(limit: number, kind: string, estimated = false, estimateAtCut?: number): AgentUsageStop {
    const spent = this.#counted;
    const basis = this.#estimateBasis(estimated);
    const cut = estimateAtCut === undefined ? '' : ` The live estimate at cancellation was ${tokensText(estimateAtCut)} tokens.`;
    return {
      scope: 'unit', bound: 'tokens', spent, limit, currency: null, unit: this.#options.unit, plugin: this.#options.plugin,
      ...(estimated ? { estimated: true as const } : {}),
      message: `${WHERE}:593: AgentMeter: the unit ${this.#options.unit} spent ${tokensText(spent)} tokens (${basis}) of its ${tokensText(limit)}-token share for ${kind}.${cut} ${this.#submitNow()}`,
    };
  }

  #stopOf(scope: 'plugin' | 'run', crossed: { readonly bound: 'tokens' | 'cost'; readonly spent: number; readonly limit: number; readonly currency: string | null }, estimated = false, kind = this.#options.kind): AgentUsageStop {
    const limitWords = crossed.bound === 'tokens' ? `${tokensText(crossed.limit)}-token` : `${String(crossed.limit)} ${String(crossed.currency)}`;
    const boundWords = scope === 'plugin'
      ? `${limitWords} bound the product's manifest declares for one run of the plugin`
      : `${limitWords} cap the fill's settings declare for the whole run`;
    const tokenBasis = 'input, output and cache writes; cache reads are not counted';
    const spentWords = crossed.bound === 'tokens' ? `${tokensText(crossed.spent)} tokens (${tokenBasis})` : `${String(crossed.spent)} ${String(crossed.currency)}`;
    return {
      scope,
      bound: crossed.bound,
      spent: crossed.spent,
      limit: crossed.limit,
      currency: crossed.currency,
      unit: this.#options.unit,
      plugin: this.#options.plugin,
      ...(estimated ? { estimated: true as const } : {}),
      message: `${WHERE}:373: AgentMeter: the plugin run ${this.#options.unit} spent ${spentWords} in the kind ${kind}, past the ${boundWords}${estimated ? ' (reached by estimate from the streamed text and the answers madarch served, before the turn reported its usage)' : ''}: the run stops with that reason`,
    };
  }

  #writeSpan(turn: Turn, record: AgentUsageRecord, afterCancellation: boolean): void {
    const attributes: Record<string, string | number | boolean> = {
      'agent.run': record.run, 'agent.unit': record.unit, 'agent.plugin': record.plugin,
      'agent.plugin.version': record.pluginVersion, 'agent.turn': `${this.#id}.${turn.id}`,
      'agent.kind': record.kind, 'agent.field': record.field, 'agent.model': record.model ?? '',
      'agent.tokens.input': record.inputTokens, 'agent.tokens.output': record.outputTokens,
      'agent.tokens.cache_write': record.cachedWriteTokens, 'agent.tokens.cache_read': record.cachedReadTokens,
      'agent.tokens.total': record.totalTokens, 'agent.tokens.capped': cappedTokensOf(record),
      ...(record.reported ? { 'agent.tokens.new_reported': cappedTokensOf(record), 'agent.usage.after_cancellation': afterCancellation } : {}),
      'agent.reported': record.reported, 'agent.usage.estimated': record.estimate === true, 'agent.turns': record.turns,
    };
    for (const amount of record.costs ?? []) attributes[`agent.cost.${amount.currency}`] = amount.amount;
    if (turn.context !== undefined) {
      attributes['agent.context.used'] = turn.context.used;
      attributes['agent.context.size'] = turn.context.size;
    }
    if (turn.overrun !== undefined) {
      attributes['agent.budget.overrun'] = true;
      attributes['agent.budget.limit'] = turn.overrun.limit;
      attributes['agent.budget.estimate_at_stop'] = turn.overrun.estimateAtStop;
      attributes['agent.budget.reported'] = turn.overrun.reported;
    }
    if (turn.stop !== undefined) {
      attributes['agent.bound.stop'] = turn.stop.bound;
      attributes['agent.bound.scope'] = turn.stop.scope;
      attributes['agent.bound.limit'] = turn.stop.limit;
    }
    withSpanSync('agent.usage', attributes, () => undefined);
  }
}
