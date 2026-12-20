import type { FillBatch, FillIntent, FillProducerContext, FillProducerInput } from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import { discover, verify } from "./graph.ts";
import { INDEX, PROMPT } from "./prompt.ts";
import {
  MAX_PROPOSALS_PER_TURN,
  MAX_PROPOSALS_TOTAL,
  parseTurn,
  type ReadTurn,
  type SubmitTurn,
  type Turn,
} from "./validate.ts";

/** Trusted adapter. Set the provider's output limit before every call, account for total token usage,
 * and pass the abort signal through to the provider or CLI process. */
export type AgentRunner = (turn: {
  readonly requestId: string;
  readonly prompt: string;
  readonly index: string;
  readonly inventory: Awaited<ReturnType<typeof discover>>;
  readonly observation: unknown;
  readonly remainingTokens: number;
  readonly signal: AbortSignal;
}) => Promise<Turn>;

const budget = (value: number | undefined, cap: number) => {
  if (value === undefined) return cap;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("Invalid agent budget");
  return Math.min(value, cap);
};

async function abortable<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => {
      const reason: unknown = signal.reason;
      reject(reason instanceof Error ? reason : new Error("Agent cancelled"));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([stopped, run()]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

type State = {
  intents: FillIntent[];
  problems: NonNullable<FillBatch["problems"]>[number][];
  observation: unknown;
  remainingTokens: number;
};

const note = (state: State, message: string) => state.problems.push({ producerId: "agent", message });
type Inventory = Awaited<ReturnType<typeof discover>>;
type Runtime = {
  ops: Operations;
  runner: AgentRunner;
  input: FillProducerInput;
  ctx: FillProducerContext;
  signal: AbortSignal;
  requestId: string;
};

async function submit(rt: Runtime, state: State, inventory: Inventory, turn: SubmitTurn): Promise<boolean> {
  if (
    turn.proposals.length > MAX_PROPOSALS_PER_TURN ||
    state.intents.length + turn.proposals.length > MAX_PROPOSALS_TOTAL
  ) {
    note(state, "Agent proposal limit reached");
    return true;
  }
  for (const proposal of turn.proposals) {
    const intent = await abortable(rt.signal, () =>
      verify(rt.ops, inventory, proposal, rt.input, rt.ctx.now, rt.signal),
    );
    if (intent) state.intents.push(intent);
    else note(state, "Rejected proposal without matching source evidence or installed owner");
  }
  state.observation = { accepted: state.intents.length, rejected: state.problems.length };
  if (turn.status === "partial") note(state, "Agent reported unresolved gaps");
  return turn.status !== "continue";
}

async function runRead(rt: Runtime, state: State, read: ReadTurn["read"]): Promise<void> {
  try {
    state.observation = await abortable(rt.signal, () => rt.ops.invoke(read.name, read.input, rt.signal));
  } catch (error) {
    if (rt.signal.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    note(state, `Agent graph read failed: ${message}`);
    state.observation = { error: message };
  }
}

async function takeTurn(rt: Runtime, state: State, inventory: Inventory): Promise<boolean> {
  const result = await abortable(rt.signal, () =>
    rt.runner({
      requestId: rt.requestId,
      prompt: PROMPT,
      index: INDEX,
      inventory,
      observation: state.observation,
      remainingTokens: state.remainingTokens,
      signal: rt.signal,
    }),
  );
  const parsed = parseTurn(result);
  if (!parsed.ok) {
    note(state, `Invalid agent turn: ${parsed.error}`);
    return true;
  }
  if (parsed.turn.tokens > state.remainingTokens) {
    note(state, "Agent token budget exceeded");
    return true;
  }
  state.remainingTokens -= parsed.turn.tokens;
  if ("read" in parsed.turn) await runRead(rt, state, parsed.turn.read);
  else if (await submit(rt, state, inventory, parsed.turn)) return true;
  if (state.remainingTokens !== 0) return false;
  note(state, "Agent token budget reached");
  return true;
}

async function runTurns(rt: Runtime, state: State, maxTurns: number) {
  const inventory = await abortable(rt.signal, () => discover(rt.ops, rt.signal));
  for (let turn = 0; turn < maxTurns; turn++) {
    if (await takeTurn(rt, state, inventory)) return;
  }
  note(state, "Agent turn budget reached");
}

function markTimeout(state: State, signal: AbortSignal, error: unknown): void {
  const reason: unknown = signal.reason;
  if (!(reason instanceof DOMException && reason.name === "TimeoutError")) throw error;
  note(state, "Agent timed out");
}

const commitOf = (input: FillProducerInput, state: State) =>
  input.source.commitSha ?? state.intents[0]?.evidence.commitSha ?? "";

export async function runAgent(
  ops: Operations,
  runner: AgentRunner,
  input: FillProducerInput,
  ctx: FillProducerContext,
): Promise<FillBatch> {
  const timeout = AbortSignal.timeout(budget(input.budget?.timeoutMs, 120_000));
  const signal = AbortSignal.any([ctx.signal, timeout]);
  const state: State = {
    intents: [],
    problems: [],
    observation: undefined,
    remainingTokens: budget(input.budget?.maxTokens, 24_000),
  };
  try {
    await runTurns(
      { ops, runner, input, ctx, signal, requestId: input.requestId ?? crypto.randomUUID() },
      state,
      budget(input.budget?.maxTurns, 24),
    );
  } catch (error) {
    markTimeout(state, signal, error);
  }
  return {
    producerId: "agent",
    commitSha: commitOf(input, state),
    intents: state.intents,
    problems: state.problems,
  };
}
