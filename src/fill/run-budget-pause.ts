/**
 * The optional soft pause of a fill (owner's decision, 2026-11-30): a person may set the spend after which a run
 * pauses, and no cap is imposed on a run that sets none.
 *
 * What the pause does, in the words of the decision: at four fifths of the spend the agent is asked, once, to finish
 * and state what it has; at the bound the run asks to pause — the same control a person's «Пауза» presses, so the
 * scheduler drains what runs, keeps every committed batch and leaves the rest of its plan for the resumed run. A fact
 * already in the graph is never withdrawn by the pause, and no retry is spent on it.
 *
 * At the bound the turn in flight is cut as well as paused (owner's decision, 2026-11-30): the turn's tool authority is
 * revoked first, so no further tool call runs and no further batch of facts is admitted, and the active ACP turn is
 * cancelled with the session's own bounded close. Every turn and host that stands active is cut, not only the one that
 * registered last (review ALX-2214): the run's slots run beside each other. The run shows `Paused by budget` only after
 * that — a status the turn could still write through would be a promise the pause does not keep. A late usage report is
 * still counted against the same run, and after the pause no prompt is asked on its behalf.
 *
 * The spend is read from the store once (`readRunObservedUsage`), at the gate's own start and after a restart or a
 * reconnect, and every later turn's spend is added to that figure as a delta (review ALX-2214, item 11): a full `SUM`
 * of the run's rows on every save would visit a growing set of rows once per turn, which is O(N²) over a run. The
 * threshold and the reason are written on the run's own record (`recordRunPauseSetting`), so both survive the process
 * that detected them.
 *
 * The notice is stated once per threshold and delivered once (`takeNotice`): it rides the next tool answer or the next
 * prompt, whichever comes first, and is never glued to every later answer of the turn (review ALX-2214).
 */
import { appendProgress, askRunControl, recordRunPauseSetting, type OrchestratorDatabase } from '../graph/fill-orchestration.js';
import type { RunObservedUsage } from '../adapters/agent-usage.js';

/** The site every message of this module names. */
const WHERE = 'src/fill/run-budget-pause.ts';

/** The most a soft pause may be reached before the agent is told to finish: four fifths (owner's decision, 2026-11-30). */
export const PAUSE_WRAP_AT = 0.8;

/** What a checkpoint found. */
export type PauseCheckpoint = 'none' | 'notice' | 'paused';

/** The store the pause reads, and the run it belongs to. */
export interface RunBudgetPauseOptions {
  readonly run: string;
  /**
   * The spend the run pauses after, when the press that built this gate named one: a whole number of tokens, as the
   * product's optional setting states it. Absent, the run's own record decides, and a record that names none takes no
   * pause — a resume that adds a bound to a run paused by hand therefore starts pausing at once (review ALX-2214).
   */
  readonly afterTokens?: number;
  /**
   * The threshold the run's own record states now, when a resume may have raised it: read at each checkpoint, because the
   * gate a resumed process builds is built before its own resume lands. A record that names none keeps the construction
   * value, so a run that never had a threshold is unchanged.
   */
  readonly afterTokensOf?: () => Promise<number | null>;
  /** The run's observed spend, read from the store (`readRunObservedUsage`): the one full read this gate makes. */
  readonly observe: () => Promise<RunObservedUsage>;
  /** The store the control and the premise are written to. */
  readonly owner: OrchestratorDatabase;
  /** The clock the control and the progress event are written with; the run's own clock when a caller leaves it out. */
  readonly clock?: () => number;
}

/** The cut one turn in flight registers: the pause calls it once at the bound, before it becomes the run's status. */
export type RunBudgetCut = (message: string) => void | Promise<void>;

/** A number with its thousands separated, for the words the agent and the page read. */
function tokensText(tokens: number): string {
  return tokens.toLocaleString('en-US');
}

/**
 * One run's soft pause: it holds the run's spend as the store stated it plus every increment the run's meters charged,
 * states the notice once at four fifths, and asks the run to pause once at the bound. It never decides from an
 * unreported spend, and it never asks twice.
 */
export class RunBudgetPause {
  readonly #options: RunBudgetPauseOptions;
  /** The threshold the run pauses after now, or null when it takes no pause. */
  #afterTokens: number | null;
  #state: PauseCheckpoint = 'none';
  #checking: Promise<PauseCheckpoint> | undefined;
  #notice: string | undefined;
  /** Whether the stated notice was delivered: one delivery per threshold, never a notice glued to every answer. */
  #delivered = false;
  /** Every active turn and host, cut together at the bound (review ALX-2214). */
  readonly #cuts = new Set<RunBudgetCut>();
  /** The run's spend as the store stated it at the last full read, plus every increment charged since. */
  #observedTokens: number | undefined;
  /** Whether any of those increments came from a report: a spend the agent never reported decides nothing. */
  #observedReported = false;
  /** What was charged before the first full read answered: added to it, never lost. */
  #pendingTokens = 0;
  #pendingReported = false;
  /** The last spend a checkpoint read: what the page and the notice are built from. */
  #observed: { readonly tokens: number; readonly reported: boolean } | undefined;

  constructor(options: RunBudgetPauseOptions) {
    if (options.afterTokens !== undefined && (!Number.isInteger(options.afterTokens) || options.afterTokens < 1)) {
      throw new Error(`${WHERE}:RunBudgetPause: the pause threshold is a whole number of tokens of 1 or more, not ${JSON.stringify(options.afterTokens)}`);
    }
    if (options.run.trim() === '') throw new Error(`${WHERE}:RunBudgetPause: a pause names the run whose spend it reads`);
    this.#options = options;
    this.#afterTokens = options.afterTokens ?? null;
  }

  /**
   * A turn in flight registers the cut the bound takes: its tool authority goes first, its batch admission closes and its
   * ACP turn is cancelled. Every active turn and host is registered here, never only the last one (review ALX-2214): the
   * run's slots run beside each other, so the bound must revoke them all, and a host that unbinds must not take another's
   * registration with it. The answer unbinds this one cut alone.
   */
  bindCut(cut: RunBudgetCut): () => void {
    this.#cuts.add(cut);
    return () => { this.#cuts.delete(cut); };
  }

  /** The spend the run pauses after right now, or null when it takes no pause. */
  get afterTokens(): number | null {
    return this.#afterTokens;
  }

  /** What the last checkpoint read, or undefined before the first one. */
  observed(): { readonly tokens: number; readonly reported: boolean } | undefined {
    return this.#observed;
  }

  /** The words the agent reads with its next tool answer or prompt, once four fifths are spent. */
  get noticeText(): string | undefined {
    return this.#notice;
  }

  /**
   * The notice for its one delivery: the next tool answer or the next prompt takes it, and no later answer repeats it.
   * Undefined before four fifths and after the notice was taken (review ALX-2214).
   */
  takeNotice(): string | undefined {
    if (this.#notice === undefined || this.#delivered) return undefined;
    this.#delivered = true;
    return this.#notice;
  }

  /** Whether the run asked to pause: after it, no new prompt is asked on this run's behalf. */
  get paused(): boolean {
    return this.#state === 'paused';
  }

  /**
   * The spend one meter charged this turn, as a delta: what the meter's rows added — an estimate as the stream charged
   * it, or the turn's report — and what its correction took back. The gate adds it to the store's figure, so no
   * checkpoint reads the run's whole spend again (review ALX-2214, item 11). A negative delta is a correction.
   */
  charge(tokens: number, reported = false): void {
    if (tokens === 0 && !reported) return;
    if (this.#observedTokens === undefined) {
      this.#pendingTokens += tokens;
      this.#pendingReported = this.#pendingReported || reported;
      return;
    }
    this.#observedTokens = Math.max(0, this.#observedTokens + tokens);
    this.#observedReported = this.#observedReported || reported;
  }

  /**
   * Reads the run's spend from the store once, and applies what was charged before it answered. A restart, a
   * reconnection and a fresh gate all start here; no later checkpoint reads the store's whole spend.
   */
  async initialize(): Promise<void> {
    if (this.#observedTokens !== undefined) return;
    const observed = await this.#options.observe();
    this.#observedTokens = observed.totalTokens + this.#pendingTokens;
    this.#observedReported = observed.reported || this.#pendingReported;
    this.#pendingTokens = 0;
    this.#pendingReported = false;
    this.#observed = { tokens: this.#observedTokens, reported: this.#observedReported };
  }

  /**
   * Takes the step the run's share calls for: the notice once at four fifths, the pause once at the bound. A spend the
   * agent never reported is unknown and decides nothing.
   */
  checkpoint(): Promise<PauseCheckpoint> {
    // A usage update and the corresponding durable save can both reach the gate, as can two units in parallel.
    this.#checking ??= this.#check().finally(() => { this.#checking = undefined; });
    return this.#checking;
  }

  async #check(): Promise<PauseCheckpoint> {
    if (this.#state === 'paused') return this.#state;
    if (this.#options.afterTokensOf !== undefined) {
      const stored = await this.#options.afterTokensOf();
      // A resumed run raises its bound: a notice computed against the old one is stale, and the next checkpoint states the
      // new share of the new bound. A resume that adds a bound to a run paused by hand switches the pause on here, and a
      // record that names none keeps the value the gate was built with, as a run that never had a threshold always did.
      if (stored !== null && stored !== this.#afterTokens) {
        this.#afterTokens = stored;
        this.#notice = undefined;
        this.#delivered = false;
        if (this.#state === 'notice') this.#state = 'none';
      }
    }
    await this.initialize();
    const afterTokens = this.#afterTokens;
    if (afterTokens === null || this.#observedTokens === undefined) return this.#state;
    const tokens = this.#observedTokens;
    this.#observed = { tokens, reported: this.#observedReported };
    if (!this.#observedReported) return this.#state;
    if (tokens >= afterTokens) {
      await this.#pause(tokens);
      return this.#state;
    }
    if (this.#notice === undefined && tokens >= afterTokens * PAUSE_WRAP_AT) {
      const percent = Math.floor((tokens / afterTokens) * 100);
      this.#state = 'notice';
      this.#notice = `You have spent ${tokensText(tokens)} tokens of the ${tokensText(afterTokens)}-token pause threshold (${String(percent)}%). Finish with what you have: state every entity and relation you have already established, with its evidence, and end your answer now.`;
    }
    return this.#state;
  }

  /**
   * Journal every reported overrun. A normal final report leaves the current attempt free to publish its admitted
   * facts. The shared cap already refuses later prompts. Pause only if a cancelled turn's report first reveals
   * that it crossed the cap.
   */
  async overrun(overrun: { readonly limit: number; readonly estimateAtStop: number; readonly reported: number }, afterCancellation: boolean): Promise<void> {
    const reason = `Run token overrun: cap ${String(overrun.limit)}, estimate at stop ${String(overrun.estimateAtStop)}, reported run spend ${String(overrun.reported)}.`;
    await appendProgress(this.#options.owner, { runId: this.#options.run, at: this.#options.clock?.() ?? Date.now(), stage: '', unitId: '', generation: null, kind: 'run-token-overrun', summary: reason });
    if (!afterCancellation || overrun.estimateAtStop > overrun.limit) return;

    // Use the same in-flight check as the soft threshold so both paths request the pause only once.
    while (this.#checking !== undefined) await this.#checking;
    if (this.#state === 'paused') return;
    this.#checking = this.#pause(overrun.reported, reason)
      .then(() => this.#state)
      .finally(() => { this.#checking = undefined; });
    await this.#checking;
  }

  async #pause(tokens: number, overrideReason?: string): Promise<void> {
    const at = this.#options.clock?.() ?? Date.now();
    const afterTokens = this.#afterTokens;
    if (afterTokens === null && overrideReason === undefined) return;
    const reason = overrideReason ?? `${WHERE}: the run paused by its budget: the agent had observed ${tokensText(tokens)} tokens of the ${tokensText(afterTokens!)} it was set to pause after`;
    await recordRunPauseSetting(this.#options.owner, { runId: this.#options.run, afterTokens, reason });
    // The authority goes first: the turn's tool calls are refused from here on, its batch admission is closed and its ACP
    // turn is cancelled. Only then is the pause asked for and shown — a status written while a turn could still write
    // through it would be a promise the pause does not keep. A cut that throws is still the turn's own end: the attempt's
    // error path handles it.
    for (const cut of [...this.#cuts]) {
      try {
        await cut(reason);
      } catch { /* the turn's own end is the attempt's error path, never a reason to keep the pause from being asked */ }
    }
    const asked = await askRunControl(this.#options.owner, { runId: this.#options.run, action: 'pause', at, whileStates: ['running', 'pausing'] });
    if (asked) {
      await appendProgress(this.#options.owner, { runId: this.#options.run, at, stage: '', unitId: '', generation: null, kind: 'run-paused', summary: reason });
    }
    this.#state = 'paused';
  }
}
