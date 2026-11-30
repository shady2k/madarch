
/**
 * The meter of a plugin's agent part (madarch-stm0.4, decision 0035, item 22): every model call is counted from the
 * agent's own usage reports — the model, the tokens in and out and the cost — per plugin run, kind and field, and the
 * run stops with the reason when a declared bound is crossed.
 *
 * What the protocol reports, as this meter reads it:
 *
 * - A `usage_update` (ACP's `SessionUpdate.usage_update`, read on 2026-11-11 at
 *   `agentclientprotocol.com/protocol/v1/prompt-turn.md`, section "Session usage updates") states the session's context
 *   (`used`, `size`, both required) and, when the adapter reports it, `cost: { amount, currency }`, whose amount is the
 *   **cumulative** cost of the session. It carries no token counts of its own.
 * - The tokens in and out come from the adapter's equivalent: the `usage` of the `session/prompt` answer. The library's
 *   generated schema (`@agentclientprotocol/sdk` 1.9.0, `PromptResponse.usage`) marks it unstable and says its fields
 *   are the "Total … across all turns"; the adapter checked here, `@agentclientprotocol/claude-agent-acp` 0.106.0
 *   (`dist/v1/acp-agent.js`, `sessionUsage`), fills it from the session's accumulated usage, so it is cumulative too.
 *   The published v1 schema states no usage on the answer at all, so an agent that reports none is a row that says so,
 *   never a zero.
 *
 * Because both reports are cumulative, the meter never adds two reports: it keeps the last total of each session and
 * counts the difference, and a reading that fell below the one before it is taken as the whole increment, because the
 * running total restarted under it. A row is one plugin run's spend in one kind, one field and one model; `turns`
 * counts the prompt turns, reported or not.
 *
 * The bounds are declared, never picked here: a plugin's `bounds:` in the product's manifest (decision 0035, item 22:
 * "a token and cost bound per run") is the unit meter's own bound, and the catalogue's token cap for the whole fill run
 * (`fill_selection_settings`, the person's press) is the one counter its plugin runs share, an `AgentRunBudget`.
 *
 * What a token bound counts is the owner's decision (2026-11-15, «Только токены без кэша»): input, output and cache
 * writes, never cache reads — an agent that re-reads a large prompt from its cache every step reports a total far above
 * what it produced, and the run's cap is about the work, not about the re-reads. Cache reads are counted and shown
 * beside the other three, and money is shown and never capped by the fill's settings.
 *
 * The bounds are enforced live: at four fifths of a token bound the meter states a notice the agent reads with its next
 * tool answer (`wrapNotice`), so it finishes with what it has; at the bound the turn is cancelled. A crossed bound is a
 * value, `AgentUsageStop`, that names the unit, the scope and the numbers; the caller keeps whatever the agent
 * produced before it and ends the unit with the reason, and never retries it.
 *
 * The spend is written through `src/adapters/agent-usage.ts` after every turn (a crash costs the turn in flight, never
 * the run), and each turn's increment is one `agent.usage` span of the run's trace, so `madarch trace` and the run page
 * state what the model calls cost. The increment is what the turn added to the row: a turn that reports no usage adds the
 * estimate the stream charged, and its span states that estimate, so the page, the row and the run's cap keep one figure.
 *
 * A turn is also visible while it is open (madarch-rcyu, review ALX-2032): the stream's estimate is charged chunk by
 * chunk, and every charge is a provisional `agent.usage` span (`agent.estimate: true`, no turn counted) of the turn its
 * `agent.turn` names. The run page reads the trace, so the figure it states is the figure the run's cap already holds,
 * before the turn answers. The turn's own span — the answer's increment or the estimate that stands for a turn that
 * reported none — answers that turn, and the provisional spans of a answered turn stop being counted: the reader in
 * `src/obs/trace-report.ts` counts a turn once, so the estimate is reconciled by the report exactly once.
 *
 * A retried unit spends in more than one attempt, and each attempt is a meter of its own: the meter adopts the rows its
 * unit already has in the store (`readAgentUsageRows`), so one row states the unit's whole spend and the page, the row,
 * the run's cap and the kind's totals keep one figure across attempts.
 */
import type { AcpPromptResult, AcpUpdate, AcpUsageReport } from './acp.js';
import type { AgentUsageAmount, AgentUsageRecord } from '../adapters/agent-usage.js';
import type { PluginBounds } from '../product/manifest/kinds.js';
import { byCodePoint } from '../model/order.js';
import { withSpanSync } from '../obs/trace.js';

/** The site every message and span of this module names. */
const WHERE = 'src/fill/agent-meter.ts';

/** The meters this process made, so a turn's spans are told apart across attempts and units. */
let meterSeq = 0;

/** One bound crossed, as the caller ends the unit with it. */
export interface AgentUsageStop {
  /** Which bound: the plugin's own, declared in the manifest, or the whole fill run's, declared in the fill's settings. */
  readonly scope: 'plugin' | 'run';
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
 * The tokens a token bound counts: input, output and cache writes, in the owner's decision of 2026-11-15 — never cache
 * reads, which an agent re-sends every step and which cost nothing to produce — and never the report's own `totalTokens`,
 * which mixes the three with the cache reads: a cache-only report spends nothing against the cap, whatever its total.
 */
export function cappedTokensOf(tokens: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedWriteTokens: number }): number {
  return tokens.inputTokens + tokens.outputTokens + tokens.cachedWriteTokens;
}

/** The most a token bound may be reached before the agent is told to finish: four fifths (owner's decision, 2026-11-15). */
export const WRAP_AT = 0.8;

/** One number as the report of a turn states it, when it is a number a meter can count. */
function counted(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The difference a cumulative reading adds, taking a reading that fell below the last as a restarted total. */
function incrementOf(current: number, last: number | undefined): number {
  if (last === undefined || current < last) return current;
  return current - last;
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
 * The one counter the plugin runs of a fill run share: the catalogue's token cap bounds the whole run, so every meter
 * of that run spends from this one, and the bound that is crossed is the run's own. (The fill's settings declare no
 * cost cap: a cost bound is the product's, per plugin, in its manifest.)
 */
export class AgentRunBudget {
  /** The tokens the run spent so far, as the meters reported them. */
  #tokens = 0;
  readonly #limit: number | undefined;

  constructor(options: { readonly tokens?: number } = {}) {
    if (options.tokens !== undefined && (!Number.isInteger(options.tokens) || options.tokens < 1)) {
      throw new Error(`${WHERE}:AgentRunBudget: a token bound is a whole number of 1 or more, not ${JSON.stringify(options.tokens)}`);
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
}

/** One row the meter holds, before it becomes a stored record. */
interface MeterRow {
  readonly unit: string;
  readonly kind: string;
  readonly field: string;
  readonly model: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedWriteTokens: number;
  cachedReadTokens: number;
  totalTokens: number;
  readonly cost: Map<string, number>;
  turns: number;
  reported: boolean;
  stopped: 'tokens' | 'cost' | null;
  /** Whose declaration the stopped bound was: the plugin's manifest, or the fill run's settings. */
  stoppedScope: 'plugin' | 'run' | null;
}

/** What the meter knows of one ACP session: the last cumulative report of each number. */
interface SessionBaseline {
  inputTokens?: number;
  outputTokens?: number;
  cachedWriteTokens?: number;
  cachedReadTokens?: number;
  totalTokens?: number;
  readonly cost: Map<string, number>;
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
  /** Where the rows go after every turn; `src/adapters/agent-usage.ts`'s `recordAgentUsage` is what a fill passes. */
  readonly save?: (rows: readonly AgentUsageRecord[]) => Promise<void> | void;
  /**
   * What earlier attempts of this unit already spent, as the store holds them (`readAgentUsageRows`): a retried unit's
   * meter starts from them, so its rows state the unit's whole spend and its save replaces, never adds.
   */
  readonly adopted?: readonly AgentUsageRecord[];
}

/** The fields one prompt turn is metered into. */
export interface MeterTurnOptions {
  /** The kind the turn works on; the meter's own kind when it is left out. */
  readonly kind?: string;
  /** The field the turn was asked to fill; `''` is the unit's work in the kind as a whole. */
  readonly field?: string;
  /** The model the session uses, as the adapter names it; null when it names none. */
  readonly model?: string | null;
}

/**
 * The meter of one plugin run: created per unit, told each prompt turn and each `session/update` the turn streams, and
 * asked whether a bound was crossed. `meterSessionUpdate` is the one function the agent part calls per session update;
 * `beginTurn` names what the turn is filling, and `endTurn` counts the turn's report and writes the spend.
 */
export class AgentMeter {
  readonly #options: AgentMeterOptions;
  readonly #rows = new Map<string, MeterRow>();
  readonly #sessions = new Map<string, SessionBaseline>();
  /** The session whose reports are cumulative now. */
  #session = '';
  #turn: Required<MeterTurnOptions>;
  #context: { readonly used: number; readonly size: number } | undefined;
  #stop: AgentUsageStop | undefined;
  /** The words the agent reads once a token bound is four fifths spent: stated once, and never after a stop. */
  #wrap: string | undefined;
  /** The tokens this turn's streamed text estimates so far, and how much of that estimate the rows and the budget hold. */
  #estimate = 0;
  #estimated = 0;
  /** Which meter this is, and which turn it is on: the trace's turns are told apart across attempts and units. */
  readonly #id = `${String(process.pid)}.${String(++meterSeq)}`;
  #turns = 0;

  constructor(options: AgentMeterOptions) {
    if (options.run.trim() === '' || options.unit.trim() === '' || options.plugin.trim() === '' || options.kind.trim() === '') {
      throw new Error(`${WHERE}:AgentMeter: a meter is named by its run, its unit, its plugin and its kind, and one of them is empty (${JSON.stringify({ run: options.run, unit: options.unit, plugin: options.plugin, kind: options.kind })})`);
    }
    this.#options = options;
    this.#turn = { kind: options.kind, field: '', model: null };
    for (const earlier of options.adopted ?? []) this.#adopt(earlier);
  }

  /** A new ACP session: its cumulative reports start from its own zero. */
  beginSession(): void {
    this.#session = String(Number(this.#session) + 1);
  }

  /** The turn about to be asked: what it fills and the model it runs on. */
  beginTurn(options: MeterTurnOptions = {}): void {
    this.#turns += 1;
    this.#turn = {
      kind: options.kind ?? this.#options.kind,
      field: options.field ?? '',
      model: options.model === undefined ? this.#turn.model : options.model,
    };
    this.#estimate = 0;
    this.#estimated = 0;
  }

  /**
   * One `session/update` of the session: a `usage_update`'s cost is counted here, and the context it states is kept
   * beside it. Answers the bound this update crossed, if it crossed one, so the caller can cancel the turn; the first
   * crossing stands, and a later one does not replace it.
   */
  meterSessionUpdate(update: AcpUpdate): AgentUsageStop | undefined {
    if (update.kind === 'usage' && update.contextUsed !== undefined && update.contextSize !== undefined) {
      this.#context = { used: update.contextUsed, size: update.contextSize };
    }
    // ACP reports no token counts until a turn ends, so the cap is held by the text the turn streams: each chunk's
    // tokens are estimated from its text (four code points a token), charged as the chunk arrives, and corrected by the
    // turn's own usage at its end (owner's decision, 2026-11-15: the cap is enforced live). An estimate that crosses a
    // bound cancels the turn at once, and the stop says the bound was reached by estimate.
    if ((update.kind === 'message' || update.kind === 'thought') && typeof update.text === 'string' && update.text !== '') {
      this.#estimate += Math.ceil([...update.text].length / 4);
      const delta = this.#estimate - this.#estimated;
      if (delta > 0) {
        this.#estimated += delta;
        const charged = { input: delta, output: 0, cacheWrite: 0, cacheRead: 0, total: delta };
        this.#add(charged, [], true);
        // The charge is stated where the page reads it, as it is made: a provisional span of this turn, which its own
        // span answers (madarch-rcyu). A run page then states the tokens the run's cap already holds, not zero.
        this.#writeSpan(charged, true);
      }
    }
    if (update.kind === 'usage' && update.cost !== undefined) {
      const baseline = this.#baseline();
      const last = baseline.cost.get(update.cost.currency);
      const delta = incrementOf(update.cost.amount, last);
      baseline.cost.set(update.cost.currency, update.cost.amount);
      if (delta > 0) this.#add({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 }, [{ amount: delta, currency: update.cost.currency }]);
    }
    return this.#stop;
  }

  /**
   * The turn ended: its answer's usage is counted (a cumulative report less the session's last), the turn is one more
   * of the row, and the spend is written. Answers the bound this turn crossed, if it crossed one.
   */
  async endTurn(result: { readonly usage?: AcpUsageReport }): Promise<AgentUsageStop | undefined> {
    const usage = result.usage;
    const row = this.#row();
    row.turns += 1;
    // A report corrects the live estimate the stream charged: the report's own numbers are the turn's spend, and the
    // estimate stands only for a turn that reports none (owner's decision, 2026-11-15).
    if (usage !== undefined) this.#correctEstimate();
    let tokensIn = 0;
    let tokensOut = 0;
    let tokensWrite = 0;
    let tokensRead = 0;
    let tokensTotal = 0;
    if (usage !== undefined) {
      const baseline = this.#baseline();
      const input = counted(usage.inputTokens);
      const output = counted(usage.outputTokens);
      const write = counted(usage.cachedWriteTokens);
      const read = counted(usage.cachedReadTokens);
      const total = counted(usage.totalTokens);
      tokensIn = input === undefined ? 0 : incrementOf(input, baseline.inputTokens);
      tokensOut = output === undefined ? 0 : incrementOf(output, baseline.outputTokens);
      tokensWrite = write === undefined ? 0 : incrementOf(write, baseline.cachedWriteTokens);
      tokensRead = read === undefined ? 0 : incrementOf(read, baseline.cachedReadTokens);
      tokensTotal = total === undefined ? 0 : incrementOf(total, baseline.totalTokens);
      if (input !== undefined) baseline.inputTokens = input;
      if (output !== undefined) baseline.outputTokens = output;
      if (write !== undefined) baseline.cachedWriteTokens = write;
      if (read !== undefined) baseline.cachedReadTokens = read;
      if (total !== undefined) baseline.totalTokens = total;
      if (input !== undefined || output !== undefined || write !== undefined || read !== undefined || total !== undefined) {
        row.reported = true;
        this.#add({ input: tokensIn, output: tokensOut, cacheWrite: tokensWrite, cacheRead: tokensRead, total: tokensTotal }, []);
      }
    }
    // The span states what this turn added to the row, and a turn that reported no usage added the estimate the stream
    // charged: the estimate stays in the row, and a span that left it out would make the run page state a spend below
    // the row's and the cap's — zero for an adapter that reports no usage at all, while the run spends (madarch-rcyu).
    const estimateStands = usage === undefined && this.#estimated > 0;
    this.#writeSpan(estimateStands
      ? { input: this.#estimated, output: 0, cacheWrite: 0, cacheRead: 0, total: this.#estimated }
      : { input: tokensIn, output: tokensOut, cacheWrite: tokensWrite, cacheRead: tokensRead, total: tokensTotal }, false);
    this.#estimate = 0;
    this.#estimated = 0;
    await this.#save();
    return this.#stop;
  }

  /** Takes the turn's live estimate back out of the rows and the shared budget: its report is the spend it states. */
  #correctEstimate(): void {
    if (this.#estimated === 0) return;
    const row = this.#row();
    row.inputTokens -= this.#estimated;
    row.totalTokens -= this.#estimated;
    this.#options.budget?.adjust(-this.#estimated);
    this.#estimated = 0;
  }

  /** The bound that ended this run, when one did. */
  stop(): AgentUsageStop | undefined {
    return this.#stop;
  }

  /** The session's context as its last `usage_update` stated it. */
  context(): { readonly used: number; readonly size: number } | undefined {
    return this.#context;
  }

  /** Every row this meter holds, as the store and the page read them. */
  rows(): AgentUsageRecord[] {
    return [...this.#rows.values()].map((row) => ({
      run: this.#options.run,
      unit: row.unit,
      plugin: this.#options.plugin,
      pluginVersion: this.#options.pluginVersion,
      kind: row.kind,
      field: row.field,
      model: row.model,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cachedWriteTokens: row.cachedWriteTokens,
      cachedReadTokens: row.cachedReadTokens,
      totalTokens: row.totalTokens,
      cost: sortedAmounts(row.cost)[0] ?? null,
      turns: row.turns,
      reported: row.reported,
      stopped: row.stopped,
      stoppedScope: row.stoppedScope,
    }));
  }

  /**
   * The run's spend as it stands: the four token counts the agent reports, the tokens a cap counts (input, output and
   * cache writes), and the cost per currency.
   */
  spent(): {
    readonly tokens: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedWriteTokens: number;
    readonly cachedReadTokens: number;
    readonly totalTokens: number;
    readonly cost: readonly AgentUsageAmount[];
  } {
    const sum = { inputTokens: 0, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 0 };
    const cost = new Map<string, number>();
    for (const row of this.#rows.values()) {
      sum.inputTokens += row.inputTokens;
      sum.outputTokens += row.outputTokens;
      sum.cachedWriteTokens += row.cachedWriteTokens;
      sum.cachedReadTokens += row.cachedReadTokens;
      sum.totalTokens += row.totalTokens;
      for (const [currency, amount] of row.cost) cost.set(currency, (cost.get(currency) ?? 0) + amount);
    }
    return { tokens: cappedTokensOf(sum), ...sum, cost: sortedAmounts(cost) };
  }

  /**
   * The words the agent reads once a token bound is four fifths spent, so it finishes with what it has (owner's
   * decision, 2026-11-15): with its next prompt and with every tool answer it reads. Undefined before that and after a
   * stop.
   */
  wrapNotice(): string | undefined {
    if (this.#stop === undefined) this.#maybeWrap(this.spent().tokens, this.#options.bounds?.tokens);
    return this.#wrap;
  }

  /**
   * The bound this run has already spent past, if it has: no prompt is asked under it (owner's decision, 2026-11-15).
   * The numbers are the counted ones — input, output and cache writes — and the shared budget carries what this unit's
   * earlier plugin runs spent, so it is read first.
   */
  overBudget(): AgentUsageStop | undefined {
    if (this.#stop !== undefined) return this.#stop;
    const budget = this.#options.budget;
    if (budget?.limit !== undefined && budget.tokens > budget.limit) {
      return this.#stopOf('run', { bound: 'tokens', spent: budget.tokens, limit: budget.limit, currency: null });
    }
    const bounds = this.#options.bounds;
    if (bounds?.tokens !== undefined) {
      const spent = this.spent().tokens;
      if (spent > bounds.tokens) return this.#stopOf('plugin', { bound: 'tokens', spent, limit: bounds.tokens, currency: null });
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
    this.beginTurn({ ...(options.kind === undefined ? {} : { kind: options.kind }), ...(options.field === undefined ? {} : { field: options.field }), ...(options.model === undefined ? {} : { model: options.model }) });
    const controller = new AbortController();
    const outer = options.signal;
    const signal = outer === undefined ? controller.signal : AbortSignal.any([controller.signal, outer]);
    const onUpdate = (update: AcpUpdate): void => {
      const stop = this.meterSessionUpdate(update);
      if (stop !== undefined && !controller.signal.aborted) controller.abort();
    };
    let result: AcpPromptResult;
    try {
      result = await session.prompt(prompt, { onUpdate, signal });
    } catch (error) {
      // A failed prompt still spent its streamed usage; retain the prompt's original failure.
      await this.endTurn({}).catch(() => undefined);
      throw error;
    }
    const stop = await this.endTurn(result);
    return { result, stop };
  }

  /** Writes the rows this meter holds now, if anything metered this run: what a unit writes once, before it ends. */
  async flush(): Promise<void> {
    await this.#save();
  }

  #baseline(): SessionBaseline {
    const held = this.#sessions.get(this.#session);
    if (held !== undefined) return held;
    const made: SessionBaseline = { cost: new Map() };
    this.#sessions.set(this.#session, made);
    return made;
  }

  #row(): MeterRow {
    const key = `${this.#turn.kind}\u0000${this.#turn.field}\u0000${this.#turn.model ?? '\u0001'}`;
    const held = this.#rows.get(key);
    if (held !== undefined) return held;
    const made: MeterRow = {
      unit: this.#options.unit, kind: this.#turn.kind, field: this.#turn.field, model: this.#turn.model,
      inputTokens: 0, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 0, cost: new Map(), turns: 0, reported: false, stopped: null, stoppedScope: null,
    };
    this.#rows.set(key, made);
    return made;
  }

  /** Counts one increment into the turn's row, and checks the declared bounds against what is spent now. */
  #add(tokens: { readonly input: number; readonly output: number; readonly cacheWrite: number; readonly cacheRead: number; readonly total: number }, cost: readonly AgentUsageAmount[], estimated = false): void {
    const row = this.#row();
    row.inputTokens += tokens.input;
    row.outputTokens += tokens.output;
    row.cachedWriteTokens += tokens.cacheWrite;
    row.cachedReadTokens += tokens.cacheRead;
    row.totalTokens += tokens.total;
    for (const amount of cost) row.cost.set(amount.currency, (row.cost.get(amount.currency) ?? 0) + amount.amount);
    if (this.#stop !== undefined) return;
    // The run's shared counter is spent here, with the same increment: it bounds the whole fill run, and the plugin's own
    // bound is checked against the meter's rows. Either may cross first; the first crossing is the reason the run stops.
    // The increment is what a cap counts — input, output and cache writes — never the cache reads the agent re-sent.
    const increment = cappedTokensOf({ inputTokens: tokens.input, outputTokens: tokens.output, cachedWriteTokens: tokens.cacheWrite });
    const budget = this.#options.budget;
    const shared = budget === undefined ? undefined : budget.spend(increment);
    if (shared !== undefined) {
      row.stopped = shared.bound;
      row.stoppedScope = 'run';
      this.#stop = this.#stopOf('run', shared, estimated);
      return;
    }
    const spent = this.spent();
    const bounds = this.#options.bounds;
    if (bounds === undefined) return;
    if (bounds.tokens !== undefined && spent.tokens > bounds.tokens) {
      row.stopped = 'tokens';
      row.stoppedScope = 'plugin';
      this.#stop = this.#stopOf('plugin', { bound: 'tokens', spent: spent.tokens, limit: bounds.tokens, currency: null }, estimated);
      return;
    }
    this.#maybeWrap(spent.tokens, bounds.tokens);
    const limit = bounds.cost;
    if (limit !== undefined) {
      const held = spent.cost.find((amount) => amount.currency === limit.currency);
      if (held !== undefined && held.amount > limit.amount) {
        row.stopped = 'cost';
        row.stoppedScope = 'plugin';
        this.#stop = this.#stopOf('plugin', { bound: 'cost', spent: held.amount, limit: limit.amount, currency: limit.currency });
      }
    }
  }

  /**
   * States the wrap notice once a token bound is four fifths spent: the agent reads it with its next tool answer and
   * finishes with what it has. The nearest bound — the run's cap or the plugin's own — is the one named.
   */
  #maybeWrap(spent: number, pluginBound: number | undefined): void {
    if (this.#wrap !== undefined) return;
    const budget = this.#options.budget;
    const limits = [
      ...(budget?.limit === undefined ? [] : [{ spent: budget.tokens, limit: budget.limit, words: `the fill run's ${tokensText(budget.limit)}-token cap` }]),
      ...(pluginBound === undefined ? [] : [{ spent, limit: pluginBound, words: `the plugin's ${tokensText(pluginBound)}-token bound` }]),
    ];
    const nearest = limits.sort((left, right) => right.spent / right.limit - left.spent / left.limit)[0];
    if (nearest === undefined || nearest.spent < nearest.limit * WRAP_AT) return;
    const percent = Math.floor((nearest.spent / nearest.limit) * 100);
    this.#wrap = `You have spent ${tokensText(nearest.spent)} tokens of ${nearest.words} (${String(percent)}%). Finish with what you have: state every entity and relation you have already established, with its evidence, and end your answer now.`;
  }

  #stopOf(scope: 'plugin' | 'run', crossed: { readonly bound: 'tokens' | 'cost'; readonly spent: number; readonly limit: number; readonly currency: string | null }, estimated = false): AgentUsageStop {
    const kind = this.#turn.kind;
    const limitWords = crossed.bound === 'tokens' ? `${tokensText(crossed.limit)}-token` : `${String(crossed.limit)} ${String(crossed.currency)}`;
    const boundWords = scope === 'plugin'
      ? `${limitWords} bound the product's manifest declares for one run of the plugin`
      : `${limitWords} cap the fill's settings declare for the whole run`;
    const spentWords = crossed.bound === 'tokens' ? `${tokensText(crossed.spent)} tokens (input, output and cache writes; cache reads are not counted)` : `${String(crossed.spent)} ${String(crossed.currency)}`;
    return {
      scope,
      bound: crossed.bound,
      spent: crossed.spent,
      limit: crossed.limit,
      currency: crossed.currency,
      unit: this.#options.unit,
      plugin: this.#options.plugin,
      ...(estimated ? { estimated: true as const } : {}),
      message: `${WHERE}:AgentMeter: the plugin run ${this.#options.unit} spent ${spentWords} in the kind ${kind}, past the ${boundWords}${estimated ? ' (reached by estimate from the streamed text, before the turn reported its usage)' : ''}: the run stops with that reason`,
    };
  }

  /**
   * One span of the run's trace for the turn's increment: what this turn's model calls cost. A provisional span
   * (`estimated`) states a charge of a turn that has not answered, and never the bounds the turn's end names.
   */
  #writeSpan(tokens: { readonly input: number; readonly output: number; readonly cacheWrite: number; readonly cacheRead: number; readonly total: number }, estimated: boolean): void {
    const row = this.#row();
    const attributes: Record<string, string | number | boolean> = {
      'agent.run': this.#options.run,
      'agent.turn': `${this.#id}.${String(this.#turns)}`,
      ...(estimated ? { 'agent.estimate': true } : {}),
      'agent.unit': this.#options.unit,
      'agent.plugin': this.#options.plugin,
      'agent.plugin.version': this.#options.pluginVersion,
      'agent.kind': row.kind,
      'agent.field': row.field,
      'agent.model': row.model ?? '',
      'agent.tokens.input': tokens.input,
      'agent.tokens.output': tokens.output,
      'agent.tokens.cache_write': tokens.cacheWrite,
      'agent.tokens.cache_read': tokens.cacheRead,
      'agent.tokens.total': tokens.total,
      'agent.tokens.capped': cappedTokensOf({ inputTokens: tokens.input, outputTokens: tokens.output, cachedWriteTokens: tokens.cacheWrite }),
      'agent.turns': estimated ? 0 : 1,
      'agent.reported': row.reported,
      'agent.row.tokens.input': row.inputTokens,
      'agent.row.tokens.output': row.outputTokens,
      'agent.row.tokens.cache_write': row.cachedWriteTokens,
      'agent.row.tokens.cache_read': row.cachedReadTokens,
      'agent.row.tokens': cappedTokensOf(row),
    };
    // A provisional span states the turn's token charge and nothing else: the cost this turn added is stated once, by the
    // span that answers it. Advancing the cost baseline here would leave the settled span with no cost to state, and the
    // report, which replaces a provisional turn by its answer, would drop the whole charge (madarch-rcyu: a turn whose
    // `usage_update` reported USD 0.50 kept that charge in the row and in the provisional span, while the completed run's
    // trace stated no cost at all).
    if (!estimated) for (const amount of this.#incrementCosts(row)) attributes[`agent.cost.${amount.currency}`] = amount.amount;
    if (this.#context !== undefined) {
      attributes['agent.context.used'] = this.#context.used;
      attributes['agent.context.size'] = this.#context.size;
    }
    if (this.#stop !== undefined && !estimated) {
      attributes['agent.bound.stop'] = this.#stop.bound;
      attributes['agent.bound.scope'] = this.#stop.scope;
      attributes['agent.bound.limit'] = this.#stop.limit;
    }
    withSpanSync('agent.usage', attributes, () => undefined);
  }

  /**
   * Starts this meter from a row an earlier attempt of its unit already spent: the row is the unit's whole spend, so the
   * attempt's own save replaces it, and its first span states only what this attempt added.
   */
  #adopt(earlier: AgentUsageRecord): void {
    const made: MeterRow = {
      unit: this.#options.unit, kind: earlier.kind, field: earlier.field, model: earlier.model,
      inputTokens: earlier.inputTokens, outputTokens: earlier.outputTokens, cachedWriteTokens: earlier.cachedWriteTokens,
      cachedReadTokens: earlier.cachedReadTokens, totalTokens: earlier.totalTokens,
      cost: new Map(earlier.cost === null ? [] : [[earlier.cost.currency, earlier.cost.amount]]),
      turns: earlier.turns, reported: earlier.reported, stopped: earlier.stopped, stoppedScope: earlier.stoppedScope,
    };
    this.#rows.set(`${made.kind}\u0000${made.field}\u0000${made.model ?? '\u0001'}`, made);
    this.#lastCostByRow.set(made, new Map(made.cost));
  }

  /** The cost this turn added, per currency: the row's total less what the row held before this turn. */
  #incrementCosts(row: MeterRow): AgentUsageAmount[] {
    const held = this.#lastCostByRow.get(row) ?? new Map<string, number>();
    const added: AgentUsageAmount[] = [];
    for (const [currency, amount] of row.cost) {
      const before = held.get(currency) ?? 0;
      if (amount > before) added.push({ amount: Number((amount - before).toFixed(6)), currency });
    }
    this.#lastCostByRow.set(row, new Map(row.cost));
    return added;
  }

  /** What each row's cost stood at when its last span was written. */
  readonly #lastCostByRow = new Map<MeterRow, Map<string, number>>();

  async #save(): Promise<void> {
    const save = this.#options.save;
    if (save === undefined) return;
    await save(this.rows());
  }
}

