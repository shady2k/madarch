import { AiError, aiFor, type AiSession, type AiTurnInput } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import { operations, type Operations } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { fillAgent } from "@madarch/plugin-fill-agent";

export const fillAgentExecutor: ServiceToken<F.FillProducer> = { name: "fill.agent.executor", version: "1.0.0" };
const AGENT_AI = aiFor("fill.agent");
const READ_TOOLS = ["graph.schema", "graph.search", "graph.show", "graph.text"] as const;
const READ_SET = new Set<string>(READ_TOOLS);
type Row = Readonly<Record<string, unknown>>;
const rec = (v: unknown): Row => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isBudgetStop = (e: unknown): e is AiError =>
  e instanceof AiError && (e.code === "budget_exceeded" || e.code === "usage_unknown");

async function discoverInventory(ops: Operations, signal: AbortSignal) {
  const observed = rec(await ops.invoke("graph.schema", {}, signal));
  const counts = new Map((Array.isArray(observed.types) ? observed.types : []).map((v) => [rec(v).type, rec(v).count]));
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

type AgentCtx = {
  readonly agent: F.FillAgentProducer;
  readonly ops: Operations;
  readonly input: F.FillProducerInput;
  readonly allowedKinds: ReadonlySet<string>;
  readonly now: () => string;
  readonly signal: AbortSignal;
  readonly intents: F.FillIntent[];
  readonly problems: F.FillProblem[];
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
  const res = await st.agent.verifyTurn({
    text,
    allowedKinds: st.allowedKinds,
    existingIntents: st.intents.length,
    existingProblems: st.problems.length,
    runInput: st.input,
    verifiedAt: st.input.verifiedAt ?? st.now(),
    signal: st.signal,
    readEvidence: async ({ id, lineStart, lineEnd }) => ({
      node: rec(await st.ops.invoke("graph.show", { id, include: ["fields", "evidence"] }, st.signal)),
      excerpt: rec(await st.ops.invoke("graph.text", { id, lineStart, lineEnd }, st.signal)),
    }),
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
    next =
      output.kind === "toolCall"
        ? await handleTool(st, output.callId, output.name, output.input)
        : await handleText(st, output.text);
  }
  if (next) st.problems.push({ producerId: st.agent.id, message: "Agent turn budget reached" });
}

const buildBudget = (b?: F.FillBudget) => ({
  maxTurns: b?.maxTurns ?? 24,
  maxTokens: b?.maxTokens ?? 24_000,
  timeoutMs: b?.timeoutMs ?? 120_000,
});

const readToolDescs = (ops: Operations) => {
  const installed = new Set(ops.list());
  return Object.fromEntries(
    READ_TOOLS.filter((n) => installed.has(n)).map((n) => [n, ops.describe(n)?.description ?? ""]),
  );
};

const langOf = (resolve: ((ws: string) => string | undefined) | undefined, ws: string | undefined, req?: string) =>
  (ws ? resolve?.(ws)?.trim() : undefined) || req?.trim() || "en";

type ExecOpts = { readonly resolveContentLanguage?: (workspaceId: string) => string | undefined };
type RunDeps = {
  readonly ops: Operations;
  readonly agent: F.FillAgentProducer;
  readonly ai?: import("@madarch/contract-ai").Ai;
  readonly resolveContentLanguage?: (workspaceId: string) => string | undefined;
};

async function executeAgent<R>(
  deps: RunDeps,
  input: F.FillProducerInput,
  runCtx: F.FillProducerContext,
  commit: (batch: F.FillBatch, signal: AbortSignal) => Promise<R>,
): Promise<R> {
  if (!deps.ai) throw new Error("AI runtime unavailable");
  const [budget, inventory] = [buildBudget(input.budget), await discoverInventory(deps.ops, runCtx.signal)];
  const contentLanguage = langOf(deps.resolveContentLanguage, runCtx.workspaceId, input.contentLanguage);
  const task = deps.agent.prepare({ inventory, contentLanguage, toolDescriptions: readToolDescs(deps.ops) });
  const requestId = input.requestId ?? `fill-agent-${crypto.randomUUID()}`;
  const session = await deps.ai.open({ requestId, instructions: task.instructions, tools: task.tools, budget }, runCtx.signal);
  const runSignal = AbortSignal.any([runCtx.signal, session.signal]);
  const st: AgentCtx = {
    agent: deps.agent,
    ops: deps.ops,
    input,
    allowedKinds: new Set(inventory.kinds.map((k) => k.kind)),
    now: runCtx.now,
    signal: runSignal,
    intents: [],
    problems: [],
  };
  try {
    await runLoop(st, session, task.initialMessage, budget.maxTurns).catch((err: unknown) => {
      if (isBudgetStop(err)) st.problems.push({ producerId: deps.agent.id, message: err.message });
      else throw err;
    });
    const sha = input.source.commitSha ?? st.intents[0]?.evidence.commitSha ?? "";
    return await commit({ producerId: deps.agent.id, commitSha: sha, intents: st.intents, problems: st.problems }, runSignal);
  } finally {
    await session.close();
  }
}

export function createFillAgentExecutor(opts: ExecOpts = {}): Plugin {
  return {
    manifest: {
      id: "fill.agent.executor",
      requires: [operations.name, fillAgent.name],
      optional: [AGENT_AI.name],
      provides: [fillAgentExecutor.name],
    },
    setup(ctx) {
      const [ops, agent, ai] = [ctx.get(operations), ctx.get(fillAgent), ctx.get(AGENT_AI)];
      if (!ops || !agent) throw new Error("Missing operations or fill.agent");
      const deps: RunDeps = { ops, agent, ...(ai ? { ai } : {}), ...(opts.resolveContentLanguage ? { resolveContentLanguage: opts.resolveContentLanguage } : {}) };
      const producer: F.FillProducer = Object.freeze({
        id: agent.id,
        name: agent.name,
        mode: "agent",
        coverage: agent.coverage,
        produces: agent.produces,
        ...(agent.reads ? { reads: agent.reads } : {}),
        run: (input, runCtx) => executeAgent(deps, input, runCtx, (batch) => Promise.resolve(batch)),
        runWithCommit: (input, runCtx, commit) => executeAgent(deps, input, runCtx, commit),
      });
      ctx.provide(fillAgentExecutor, producer);
    },
  };
}
