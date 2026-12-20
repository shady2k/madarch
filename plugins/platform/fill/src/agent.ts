import type { Ai } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { KindCatalog } from "./plan.ts";

const READ_TOOLS = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
const budgetOf = (b?: F.FillBudget) => ({
  maxTurns: b?.maxTurns ?? 24,
  maxTokens: b?.maxTokens ?? 24_000,
  timeoutMs: b?.timeoutMs ?? 120_000,
});
const toolDescsOf = (ops: Operations) =>
  Object.fromEntries(
    ops
      .list()
      .filter((n) => READ_TOOLS.has(n))
      .map((n) => [n, ops.describe(n)?.description ?? ""]),
  );

export async function runAgentFill<R>(
  ai: Ai | undefined,
  ops: Operations,
  catalog: KindCatalog,
  p: F.FillAgentProducer,
  input: F.FillProducerInput,
  req: string,
  contentLanguage: string,
  sig: AbortSignal,
  now: () => string,
  commit: (b: F.FillBatch, s: AbortSignal) => Promise<R>,
): Promise<R> {
  if (!ai) throw new Error("AI runtime unavailable");
  const observed = await ops.invoke("graph.schema", {}, sig);
  const schemas = await Promise.all(
    [...catalog.writable].map(async ([k, pf]) => [k, pf, await ops.invoke(`${pf}.schema`, {}, sig)] as const),
  );
  const readTool = (n: string, a: unknown, sg: AbortSignal) =>
    READ_TOOLS.has(n) ? ops.invoke(n, a, sg) : Promise.reject(new Error(`Invalid tool: ${n}`));
  const sess = p.createSession({
    observed,
    schemas,
    contentLanguage,
    toolDescs: toolDescsOf(ops),
    input,
    allowedKinds: new Set(catalog.writable.keys()),
    now,
    readTool,
  });
  const { instructions, tools, initialMessage } = sess.task;
  const aiSess = await ai.open({ requestId: req, instructions, tools, budget: budgetOf(input.budget) }, sig);
  const runSig = AbortSignal.any([sig, aiSess.signal]);
  try {
    await aiSess.run?.(initialMessage, sess.handlers, runSig);
    return await commit(sess.finish(), runSig);
  } finally {
    await aiSess.close();
  }
}
