import { AiError, type Ai, type AiBudget, type AiTurnInput } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";

const READ_TOOLS = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
type Row = Readonly<Record<string, unknown>>;
const rec = (v: unknown): Row => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const toArr = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function cap(val: number | undefined, max: number): number {
  if (val === undefined) return max;
  if (!Number.isSafeInteger(val) || val < 1) throw new Error("Invalid agent budget");
  return Math.min(val, max);
}

const buildBudget = (b?: F.FillBudget): AiBudget => ({
  maxTurns: cap(b?.maxTurns, 24),
  maxTokens: cap(b?.maxTokens, 24_000),
  timeoutMs: cap(b?.timeoutMs, 120_000),
});

async function discoverInventory(ops: Operations, signal: AbortSignal) {
  const observed = rec(await ops.invoke("graph.schema", {}, signal));
  const counts = new Map(toArr(observed.types).map((v) => [rec(v).type, rec(v).count]));
  const [names, kinds] = [ops.list(), [] as { kind: string; schema: Row; observedCount: unknown }[]];
  const allowed = new Set(names);
  for (const name of names) {
    if (!name.endsWith(".upsert")) continue;
    const prefix = name.slice(0, -7);
    const kind = ops.describe(name)?.entityKind;
    if (!kind || !allowed.has(`${prefix}.schema`)) continue;
    signal.throwIfAborted();
    const schema = rec(await ops.invoke(`${prefix}.schema`, {}, signal));
    if (schema.kind === kind) kinds.push({ kind, schema, observedCount: counts.get(prefix) ?? 0 });
  }
  return { kinds, observed };
}

type AgentState = {
  readonly agent: F.FillAgentProducer;
  readonly ops: Operations;
  readonly input: F.FillProducerInput;
  readonly allowedKinds: ReadonlySet<string>;
  readonly now: () => string;
  readonly signal: AbortSignal;
  readonly intents: F.FillIntent[];
  readonly problems: F.FillProblem[];
};
const note = (st: AgentState, message: string): void => {
  st.problems.push({ producerId: st.agent.id, message });
};

async function verifyOne(st: AgentState, raw: unknown): Promise<void> {
  const parsed = st.agent.parseProposal(raw, st.allowedKinds);
  if (!parsed) {
    note(st, "Rejected proposal without matching source evidence or installed owner");
    return;
  }
  const { id, lineStart, lineEnd } = parsed.citation;
  const node = rec(await st.ops.invoke("graph.show", { id, include: ["fields", "evidence"] }, st.signal));
  const excerpt = rec(await st.ops.invoke("graph.text", { id, lineStart, lineEnd }, st.signal));
  const intent = await st.agent.verifyEvidence(parsed, node, excerpt, st.input, st.input.verifiedAt ?? st.now());
  if (intent) st.intents.push(intent);
  else note(st, "Rejected proposal without matching source evidence or installed owner");
}

async function handleText(st: AgentState, text: string): Promise<AiTurnInput | undefined> {
  const parsed = st.agent.parseResponse(text);
  if (!parsed.ok) {
    note(st, `Invalid agent turn: ${parsed.error}`);
    return undefined;
  }
  if (
    parsed.proposals.length > st.agent.maxProposalsPerTurn ||
    st.intents.length + parsed.proposals.length > st.agent.maxProposalsTotal
  ) {
    note(st, "Agent proposal limit reached");
    return undefined;
  }
  for (const proposal of parsed.proposals) {
    st.signal.throwIfAborted();
    await verifyOne(st, proposal);
  }
  if (parsed.status === "partial") note(st, "Agent reported unresolved gaps");
  if (parsed.status !== "continue") return undefined;
  return { kind: "text", text: JSON.stringify({ accepted: st.intents.length, rejected: st.problems.length }) };
}

async function handleTool(
  st: AgentState,
  callId: string,
  name: string,
  input: unknown,
): Promise<AiTurnInput | undefined> {
  if (!callId.trim() || !READ_TOOLS.has(name)) {
    note(st, `Invalid agent tool call: ${name}`);
    return undefined;
  }
  try {
    return { kind: "toolResult", callId, value: await st.ops.invoke(name, input, st.signal) };
  } catch (err) {
    if (st.signal.aborted) throw err;
    const message = errMsg(err);
    note(st, `Agent graph read failed: ${message}`);
    return { kind: "toolResult", callId, value: { error: message } };
  }
}

async function runSessionLoop(
  st: AgentState,
  session: Awaited<ReturnType<Ai["open"]>>,
  initialMessage: string,
  maxTurns: number,
): Promise<void> {
  let next: AiTurnInput | undefined = { kind: "text", text: initialMessage };
  for (let i = 0; i < maxTurns && next; i++) {
    st.signal.throwIfAborted();
    const { output } = await session.turn(next, st.signal);
    next =
      output.kind === "toolCall"
        ? await handleTool(st, output.callId, output.name, output.input)
        : await handleText(st, output.text);
  }
  if (next) note(st, "Agent turn budget reached");
}

const isBudgetStop = (err: unknown): err is AiError =>
  err instanceof AiError && (err.code === "budget_exceeded" || err.code === "usage_unknown");
const langOf = (input: F.FillProducerInput): string => input.contentLanguage?.trim() || "en";
const shaOf = (input: F.FillProducerInput, intents: readonly F.FillIntent[]): string =>
  input.source.commitSha ?? intents[0]?.evidence.commitSha ?? "";

export async function runAgentFill(
  ai: Ai | undefined,
  ops: Operations,
  agent: F.FillAgentProducer,
  input: F.FillProducerInput,
  requestId: string,
  signal: AbortSignal,
  now: () => string,
): Promise<F.FillBatch> {
  if (!ai) throw new Error("AI runtime unavailable");
  const budget = buildBudget(input.budget);
  const inventory = await discoverInventory(ops, signal);
  const task = agent.prepare({ inventory, contentLanguage: langOf(input) });
  const session = await ai.open({ requestId, instructions: task.instructions, tools: task.tools, budget }, signal);
  const st: AgentState = {
    agent,
    ops,
    input,
    allowedKinds: new Set(inventory.kinds.map((k) => k.kind)),
    now,
    signal,
    intents: [],
    problems: [],
  };
  try {
    await runSessionLoop(st, session, task.initialMessage, budget.maxTurns);
  } catch (err) {
    if (isBudgetStop(err)) note(st, err.message);
    else throw err;
  } finally {
    await session.close();
  }
  return { producerId: agent.id, commitSha: shaOf(input, st.intents), intents: st.intents, problems: st.problems };
}
