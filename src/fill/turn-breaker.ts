/**
 * The hard loop breaker of one agent turn (madarch-stm0.15, PR 1 section 2; owner's decision, 2026-11-30): it works
 * whether or not the run has a token bound, and it is the guard no setting may switch off.
 *
 * What it counts, and when:
 *
 * - Every tool call is counted **before** it is dispatched, its refusals included: the count is the tool boundary's
 *   own (`src/fill/agent-graph.ts` and `src/plugin/agent.ts` ask it first), never a number read back from the agent's
 *   prose. The ACP transport reports one call as a `tool_call` and any number of `tool_call_update`s carrying the same
 *   `toolCallId`; those are the agent telling madarch what it is doing, not extra calls, so they are not counted here
 *   at all — one `tools/call` is one call.
 * - Only a new committed batch of facts moves the checkpoint: `recordProgressCheckpoint()` is called after the graph's
 *   writer committed a batch and nowhere else. Reads, text, heartbeats and duplicate acks never move it.
 * - Refusals are counted by a normalized signature — the tool, the arguments in canonical order and the refusal's own
 *   words stripped of their place — so the same operation at the same inputs counts as a repetition whatever the agent
 *   calls it in its prose. A checkpoint clears the series: the refusals before it were worked around.
 *
 * A tripped breaker is a value, `TurnBreakerStop`, that names what crossed and the numbers; the caller cuts the turn's
 * tool authority off, aborts the ACP turn with a bounded close, and ends the unit with a typed reason the run does not
 * retry (see `src/fill/unit-bound.ts`).
 *
 * The bounds are derived from the unit's own plan, never picked here: `breakerLimitsOf` reads what the turn must
 * answer — its kinds, its relations and the fields of its named outputs — and holds the initial research and the
 * idle-call series apart, with headroom for the schema card, paged reads and the writes after each batch. The
 * repeated-refusal series is three: the third identical refusal at unchanged inputs cannot teach the agent anything
 * that the second did not, and a series that kept growing would be the loop this breaker exists to stop.
 */
import { canonicalJson } from '../model/canonical.js';

/** The site every message of this module names. */
const WHERE = 'src/fill/turn-breaker.ts';

/** What a turn must answer, as the unit's own plan states it: the input of the bounds this module derives. */
export interface TurnPlanShape {
  /** The output kinds the turn fills. */
  readonly kinds: number;
  /** The relations it may state, as its contract declares them. */
  readonly relations: number;
  /** The fields of its named outputs, whose values the agent must state. */
  readonly fields: number;
  /**
   * The kinds the unit reads before it can state its first fact, as its own plan declares them: each one costs a listing
   * of its documents and the reads of a page of them, so a unit that reads more is allowed the research that reading
   * takes before its first committed batch (review ALX-2214).
   */
  readonly inputs?: number;
  /** Minimum calls available before a batch is expected, for units whose initial research needs more room. */
  readonly researchCalls?: number;
}

/** The bounds one turn is held to. They are derived by `breakerLimitsOf`, never read from a setting. */
export interface TurnBreakerLimits {
  /** The most tool calls one turn may make, its refusals included. */
  readonly calls: number;
  /** The optional tool-call limit between committed batches. */
  readonly idleCalls?: number;
  /** How many times one normalized refusal may repeat before the turn is cut. */
  readonly repeatedFailures: number;
}

/**
 * The constants the derivation stands on, named once.
 *
 * `BASELINE_READS` is the planned initial research every unit makes: the schema card, one checked example query, the
 * service lookups a fill needs to name its own repository and product, and one page of reads before the first fact is
 * written. `READS_PER_DECLARED` is the research one more declared item may take: one lookup and one page of reads for
 * a relation, one page for a kind, one read per field's source. `READS_PER_INPUT` is the research one kind the unit
 * reads adds before its first fact: one listing of that kind's documents, one page of their reads and one re-read of
 * the source a fact cites as its evidence. `HEADROOM` is how much larger the whole turn's call bound is than its idle
 * bound: the agent re-reads, pages and then writes after each committed batch, and a witness that only counted the
 * first stretch would cut a working turn. The three derived terms are what keeps a working turn of a small unit — one
 * kind, one field, no relations — from being cut while it still reads its sources (review ALX-2214: thirteen useful
 * reads of a repository stopped a working turn).
 */
const BASELINE_READS = 8;
const READS_PER_DECLARED = 2;
const READS_PER_INPUT = 3;
const HEADROOM = 4;
/** The repeated-refusal series: see the module's words above. */
const REPEATED_FAILURES = 3;

/** The bounds a unit's plan derives: the initial research and the whole turn's headroom, both from what it must answer. */
export function breakerLimitsOf(shape: TurnPlanShape) {
  const declared = shape.kinds + shape.relations + shape.fields;
  const idleCalls = BASELINE_READS + READS_PER_DECLARED * declared + READS_PER_INPUT * (shape.inputs ?? 0);
  const calls = HEADROOM * idleCalls;
  return { calls, idleCalls: Math.min(calls, Math.max(idleCalls, shape.researchCalls ?? 0)), repeatedFailures: REPEATED_FAILURES };
}

/** What crossed, and the numbers it crossed with. */
export interface TurnBreakerStop {
  /** Which bound tripped: the turn's whole call budget, its idle-call series, or one repeated refusal. */
  readonly bound: 'calls' | 'idle-calls' | 'repeated-failure' | 'budget-pause';
  /** The tool of the call that tripped it, when a call did. */
  readonly tool: string | null;
  /** The calls the turn made, the one that tripped it included. */
  readonly calls: number;
  /** The calls it made since the last committed batch. */
  readonly idleCalls: number;
  /** The limit that was crossed. */
  readonly limit: number;
  /** The words a person reads: the file and site, the turn, what crossed and the numbers. */
  readonly message: string;
}

/** The verdict one call is given before it is dispatched. */
export interface TurnBreakerVerdict {
  /** False once the breaker tripped: the tool has no authority and the call is refused, not answered. */
  readonly allowed: boolean;
  /** The stop that cut the turn, once it is tripped. */
  readonly stop?: TurnBreakerStop;
}

/** One tool answer, as the boundary saw it: whether the answer is a refusal, and what it said. */
export interface TurnToolOutcome {
  readonly isError: boolean;
  /** The refusal's own words, as the tool answered them. */
  readonly message?: string;
}

/** The tool boundary's own name for a call, so the normalized signature stands on the operation: the ACP tool name. */
function normalizedArguments(args: unknown): string {
  try {
    return canonicalJson(args ?? null);
  } catch {
    return JSON.stringify(typeof args);
  }
}

/** Whether a code point is a decimal digit, so a place is read by plain scanning and never by a pattern. */
function digit(at: number, text: string): boolean {
  const code = text.charCodeAt(at);
  return code >= 48 && code <= 57;
}

/**
 * The words of a refusal without the place it names: a refusal starts `file:line[:column]: the words`, and the same
 * words from the same file at the same line are the same refusal — the place is where it was read, never a new failure.
 * The place is found by scanning from each colon: a run of digits after one, an optional `:digits` beside it and a
 * `: ` after either. Text that names no place is the words themselves.
 */
function withoutPlace(message: string): string {
  let colon = message.indexOf(':');
  while (colon > 0 && colon < 300) {
    let at = colon + 1;
    const start = at;
    while (at < message.length && digit(at, message)) at++;
    if (at > start) {
      let end = at;
      if (message[at] === ':' && digit(at + 1, message)) {
        at += 1;
        while (at < message.length && digit(at, message)) at++;
        end = at;
      }
      if (message[end] === ':' && message[end + 1] === ' ') return message.slice(end + 2);
    }
    colon = message.indexOf(':', colon + 1);
  }
  return message;
}

/**
 * The refusal's signature: the tool, its arguments and the reason. The reason's place — the file, line and column a
 * refusal names — is left out first, because the same refusal says its place and the same place is not a new failure;
 * what remains is the refusal's own words.
 */
function refusalSignature(tool: string, args: unknown, message: string | undefined): string {
  return `${tool}\u0000${normalizedArguments(args)}\u0000${withoutPlace(message ?? '')}`;
}

/**
 * The breaker of one turn: counted per call before dispatch, renewed only by a committed batch, and tripped by a bound
 * of the unit's own plan. It holds no I/O and answers values; the caller refuses the call, aborts the turn and raises
 * the typed reason.
 */
export class TurnBreaker {
  readonly #limits: TurnBreakerLimits;
  #calls = 0;
  #idleCalls = 0;
  #stop: TurnBreakerStop | undefined;
  /** How many times each normalized refusal repeated since the last committed batch. */
  readonly #refusals = new Map<string, number>();

  constructor(limits: TurnBreakerLimits) {
    for (const [name, value] of Object.entries(limits)) {
      if (!Number.isInteger(value) || value < 1) throw new Error(`${WHERE}:TurnBreaker: the ${name} bound is a whole number of 1 or more, not ${JSON.stringify(value)}`);
    }
    this.#limits = limits;
  }

  /** The bounds this breaker holds, as they were derived. */
  get limits(): TurnBreakerLimits {
    return this.#limits;
  }

  /** The calls the turn made so far, its refusals included. */
  get calls(): number {
    return this.#calls;
  }

  /** The calls it made since the last committed batch. */
  get idleCalls(): number {
    return this.#idleCalls;
  }

  /** The stop that cut this turn, when one did. */
  stop(): TurnBreakerStop | undefined {
    return this.#stop;
  }

  /**
   * One tool call, before it is dispatched. The count is spent here whatever the call answers, so a tool that refuses
   * every time is not a way to keep the turn alive; once the breaker is tripped every later call is refused with the
   * same stop and the tool keeps no authority.
   */
  beforeToolCall(tool: string): TurnBreakerVerdict {
    if (this.#stop !== undefined) return { allowed: false, stop: this.#stop };
    this.#calls += 1;
    const idleLimit = this.#limits.idleCalls;
    if (idleLimit !== undefined) this.#idleCalls += 1;
    if (this.#calls > this.#limits.calls) return this.#trip('calls', tool, this.#limits.calls);
    if (idleLimit !== undefined && this.#idleCalls > idleLimit) return this.#trip('idle-calls', tool, idleLimit);
    return { allowed: true };
  }

  /**
   * One tool answer, after the tool ran: a refusal repeats its normalized signature, and a repeated signature is the
   * series this breaker exists for. An answer that is no refusal teaches nothing about a loop and leaves the series
   * where it stood; a committed batch, not an answer, is what clears it.
   */
  afterToolCall(tool: string, args: unknown, outcome: TurnToolOutcome): TurnBreakerVerdict {
    if (this.#stop !== undefined) return { allowed: false, stop: this.#stop };
    if (!outcome.isError) return { allowed: true };
    const signature = refusalSignature(tool, args, outcome.message);
    const repeated = (this.#refusals.get(signature) ?? 0) + 1;
    this.#refusals.set(signature, repeated);
    if (repeated >= this.#limits.repeatedFailures) return this.#trip('repeated-failure', tool, this.#limits.repeatedFailures);
    return { allowed: true };
  }

  /**
   * A batch of facts this turn committed: the one thing that moves the checkpoint. The idle series and the refusal
   * series start again from it, because what they counted was work the commit answered.
   */
  recordProgressCheckpoint(): void {
    if (this.#stop !== undefined) return;
    this.#idleCalls = 0;
    this.#refusals.clear();
  }

  /**
   * Cuts the turn from outside the call path, with a reason the caller owns: the run's soft budget pause uses it when
   * the observed spend crosses the bound, so no further tool call runs and the turn ends with the typed reason.
   */
  cut(bound: 'budget-pause', message: string): TurnBreakerStop {
    // The usage report can arrive as the adapter drains a turn cut by the loop breaker. The run still has to pause.
    const prior = this.#stop;
    if (prior?.bound === bound) return prior;
    const reason = prior === undefined ? message : `${message}. Before the usage report arrived: ${prior.message}`;
    this.#stop = this.#stopOf(bound, null, this.#limits.calls, reason);
    return this.#stop;
  }

  #trip(bound: 'calls' | 'idle-calls' | 'repeated-failure', tool: string, limit: number): TurnBreakerVerdict {
    const words = bound === 'calls'
      ? `the turn asked for more than ${String(limit)} tool calls`
      : bound === 'idle-calls'
        ? `the turn asked for ${String(limit)} tool calls without a committed batch since the last checkpoint`
        : `the same refusal repeated ${String(limit)} times at unchanged inputs`;
    const idleLimit = this.#limits.idleCalls;
    const checkpoint = idleLimit === undefined ? '' : `, ${String(this.#idleCalls)} since the checkpoint`;
    const betweenBatches = idleLimit === undefined ? '' : `, ${idleLimit} between batches`;
    const allowance = `${this.#limits.calls} calls total${betweenBatches}, ${this.#limits.repeatedFailures} matching refusals`;
    this.#stop = this.#stopOf(bound, tool, limit, `${WHERE}:TurnBreaker: ${words} (call ${String(this.#calls)} of the turn${checkpoint}): the turn is cut and its unit ends with this reason. Allowed: ${allowance}.`);
    return { allowed: false, stop: this.#stop };
  }

  #stopOf(bound: TurnBreakerStop['bound'], tool: string | null, limit: number, message: string): TurnBreakerStop {
    return { bound, tool, calls: this.#calls, idleCalls: this.#idleCalls, limit, message };
  }
}
