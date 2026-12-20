import type { Ai } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { KindCatalog } from "./plan.ts";

const READ_TOOLS = ["graph.schema", "graph.search", "graph.show", "graph.text"] as const;
const rec = (v: unknown): Readonly<Record<string, unknown>> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Readonly<Record<string, unknown>>) : {};

async function callTool(ops: Operations, id: string, callId: string, name: string, input: unknown, signal: AbortSignal, problems: F.FillProblem[]) {
  if (!callId.trim() || !(READ_TOOLS as readonly string[]).includes(name)) {
    problems.push({ producerId: id, message: `Invalid agent tool call: ${name}` });
    return { error: `Invalid tool: ${name}` };
  }
  try {
    return await ops.invoke(name, input, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    problems.push({ producerId: id, message: `Agent graph read failed: ${msg}` });
    return { error: msg };
  }
}

type RunAgentParams = {
  ai?: Ai;
  ops: Operations;
  catalog: KindCatalog;
  agent: F.FillAgentProducer;
  input: F.FillProducerInput;
  requestId: string;
  contentLanguage: string;
  signal: AbortSignal;
  now: () => string;
};

async function openFillSession(p: RunAgentParams) {
  if (!p.ai) throw new Error("AI runtime unavailable");
  const b = p.input.budget;
  const budget = { maxTurns: b?.maxTurns ?? 24, maxTokens: b?.maxTokens ?? 24_000, timeoutMs: b?.timeoutMs ?? 120_000 };
  const observed = rec(await p.ops.invoke("graph.schema", {}, p.signal));
  const schemas = await Promise.all(
    [...p.catalog.writable].map(async ([k, pf]) => [k, pf, rec(await p.ops.invoke(`${pf}.schema`, {}, p.signal))] as const),
  );
  const installed = new Set(p.ops.list());
  const toolDescriptions = Object.fromEntries(READ_TOOLS.filter((n) => installed.has(n)).map((n) => [n, p.ops.describe(n)?.description ?? ""]));
  const task = p.agent.prepare({ observed, schemas, contentLanguage: p.contentLanguage, toolDescriptions });
  const session = await p.ai.open({ requestId: p.requestId, instructions: task.instructions, tools: task.tools, budget }, p.signal);
  return { session, task };
}

export async function runAgentFill<R>(p: RunAgentParams, commit: (batch: F.FillBatch, signal: AbortSignal) => Promise<R>): Promise<R> {
  const { session, task } = await openFillSession(p);
  const runSignal = AbortSignal.any([p.signal, session.signal]);
  const [intents, problems, allowedKinds] = [[] as F.FillIntent[], [] as F.FillProblem[], new Set(p.catalog.writable.keys())];
  const readEvidence = async ({ id, lineStart, lineEnd }: F.FillAgentCitation) => ({
    node: rec(await p.ops.invoke("graph.show", { id, include: ["fields", "evidence"] }, runSignal)),
    excerpt: rec(await p.ops.invoke("graph.text", { id, lineStart, lineEnd }, runSignal)),
  });
  try {
    await session.run?.(
      task.initialMessage,
      {
        onToolCall: (callId, name, arg, sg) => callTool(p.ops, p.agent.id, callId, name, arg, sg, problems),
        onText: async (text, sg) => {
          const res = await p.agent.verifyTurn({
            text,
            allowedKinds,
            existingIntents: intents.length,
            existingProblems: problems.length,
            runInput: p.input,
            verifiedAt: p.input.verifiedAt ?? p.now(),
            signal: sg,
            readEvidence,
          });
          intents.push(...res.intents);
          problems.push(...res.problems);
          return res.nextMessage;
        },
        onStop: (message) => {
          problems.push({ producerId: p.agent.id, message });
        },
      },
      runSignal,
    );
    const sha = p.input.source.commitSha ?? intents[0]?.evidence.commitSha ?? "";
    return await commit({ producerId: p.agent.id, commitSha: sha, intents, problems }, runSignal);
  } finally {
    await session.close();
  }
}
