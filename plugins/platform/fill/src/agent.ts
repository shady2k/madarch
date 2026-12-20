import { AiError, type Ai, type AiBudget, type AiSession, type AiTurnInput } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { KindCatalog } from "./plan.ts";

const READ_TOOLS = ["graph.schema", "graph.search", "graph.show", "graph.text"] as const;
const READ_SET = new Set<string>(READ_TOOLS);
type Row = Readonly<Record<string, unknown>>;
const rec = (v: unknown): Row => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const buildBudget = (b?: F.FillBudget): AiBudget => ({
  maxTurns: b?.maxTurns ?? 24,
  maxTokens: b?.maxTokens ?? 24_000,
  timeoutMs: b?.timeoutMs ?? 120_000,
});
async function discoverInventory(ops: Operations, catalog: KindCatalog, signal: AbortSignal) {
  const observed = rec(await ops.invoke("graph.schema", {}, signal));
  const counts = new Map((Array.isArray(observed.types) ? observed.types : []).map((v) => [rec(v).type, rec(v).count]));
  const kinds: { kind: string; schema: Row; observedCount: unknown }[] = [];
  for (const [kind, prefix] of catalog.writable) {
    signal.throwIfAborted();
    const schema = rec(await ops.invoke(`${prefix}.schema`, {}, signal));
    if (schema.kind === kind) kinds.push({ kind, schema, observedCount: counts.get(prefix) ?? 0 });
  }
  return { kinds, observed };
}
const readToolDescriptions = (ops: Operations): Record<string, string> =>
  Object.fromEntries(READ_TOOLS.filter((n) => ops.list().includes(n)).map((n) => [n, ops.describe(n)?.description ?? ""]));
type AgentCtx = {
  agent: F.FillAgentProducer;
  ops: Operations;
  input: F.FillProducerInput;
  allowedKinds: ReadonlySet<string>;
  now: () => string;
  signal: AbortSignal;
  intents: F.FillIntent[];
  problems: F.FillProblem[];
};
async function handleTool(st: AgentCtx, callId: string, name: string, input: unknown): Promise<AiTurnInput | undefined> {
  if (!callId.trim() || !READ_SET.has(name)) {
    st.problems.push({ producerId: st.agent.id, message: `Invalid agent tool call: ${name}` });
    return undefined;
  }
  try {
    return { kind: "toolResult", callId, value: await st.ops.invoke(name, input, st.signal) };
  } catch (err) {
    if (st.signal.aborted) throw err;
    const msg = errMsg(err);
    st.problems.push({ producerId: st.agent.id, message: `Agent graph read failed: ${msg}` });
    return { kind: "toolResult", callId, value: { error: msg } };
  }
}
async function handleText(st: AgentCtx, text: string): Promise<AiTurnInput | undefined> {
  const readEvidence = async ({ id, lineStart, lineEnd }: F.FillAgentCitation) => ({
    node: rec(await st.ops.invoke("graph.show", { id, include: ["fields", "evidence"] }, st.signal)),
    excerpt: rec(await st.ops.invoke("graph.text", { id, lineStart, lineEnd }, st.signal)),
  });
  const res = await st.agent.verifyTurn({
    text,
    allowedKinds: st.allowedKinds,
    existingIntents: st.intents.length,
    existingProblems: st.problems.length,
    runInput: st.input,
    verifiedAt: st.input.verifiedAt ?? st.now(),
    signal: st.signal,
    readEvidence,
  });
  st.intents.push(...res.intents);
  st.problems.push(...res.problems);
  return res.nextMessage !== undefined ? { kind: "text", text: res.nextMessage } : undefined;
}
async function runLoop(st: AgentCtx, session: AiSession, initialMessage: string, maxTurns: number): Promise<void> {
  let next: AiTurnInput | undefined = { kind: "text", text: initialMessage };
  for (let i = 0; i < maxTurns && next; i++) {
    st.signal.throwIfAborted();
    const { output } = await session.turn(next, st.signal);
    next = output.kind === "toolCall" ? await handleTool(st, output.callId, output.name, output.input) : await handleText(st, output.text);
  }
  if (next) st.problems.push({ producerId: st.agent.id, message: "Agent turn budget reached" });
}
const isBudgetStop = (e: unknown): e is AiError => e instanceof AiError && (e.code === "budget_exceeded" || e.code === "usage_unknown");
export async function runAgentFill<R>(
  p: { ai?: Ai; ops: Operations; catalog: KindCatalog; agent: F.FillAgentProducer; input: F.FillProducerInput; requestId: string; contentLanguage: string; signal: AbortSignal; now: () => string },
  commit: (batch: F.FillBatch, signal: AbortSignal) => Promise<R>,
): Promise<R> {
  if (!p.ai) throw new Error("AI runtime unavailable");
  const [budget, inventory] = [buildBudget(p.input.budget), await discoverInventory(p.ops, p.catalog, p.signal)];
  const task = p.agent.prepare({ inventory, contentLanguage: p.contentLanguage, toolDescriptions: readToolDescriptions(p.ops) });
  const session = await p.ai.open({ requestId: p.requestId, instructions: task.instructions, tools: task.tools, budget }, p.signal);
  const runSignal = AbortSignal.any([p.signal, session.signal]);
  const st: AgentCtx = { ...p, allowedKinds: new Set(inventory.kinds.map((k) => k.kind)), signal: runSignal, intents: [], problems: [] };
  try {
    try {
      await runLoop(st, session, task.initialMessage, budget.maxTurns);
    } catch (err) {
      if (isBudgetStop(err)) st.problems.push({ producerId: p.agent.id, message: err.message });
      else throw err;
    }
    const sha = p.input.source.commitSha ?? st.intents[0]?.evidence.commitSha ?? "";
    return await commit({ producerId: p.agent.id, commitSha: sha, intents: st.intents, problems: st.problems }, runSignal);
  } finally {
    await session.close();
  }
}
