import type { Ai } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { KindCatalog } from "./plan.ts";

const READ_TOOLS = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
export type AgentRt = {
  ops: Operations;
  ai: Ai | undefined;
  now: () => string;
  resolveContentLanguage: ((ws: string) => string | undefined) | undefined;
};
const toolDescsOf = (ops: Operations) =>
  Object.fromEntries(ops.list().filter((n) => READ_TOOLS.has(n)).map((n) => [n, ops.describe(n)?.description ?? ""]));
const readToolOf = (ops: Operations) => (n: string, a: unknown, sg: AbortSignal) =>
  READ_TOOLS.has(n) ? ops.invoke(n, a, sg) : Promise.reject(new Error(`Invalid tool: ${n}`));

export async function runAgentFill<R>(
  rt: AgentRt,
  catalog: KindCatalog,
  p: F.FillAgentProducer,
  input: F.FillRunInput,
  pInput: F.FillProducerInput,
  req: string,
  sig: AbortSignal,
  commit: (b: F.FillBatch, s: AbortSignal) => Promise<R>,
): Promise<R> {
  if (!rt.ai) throw new Error("AI runtime unavailable");
  const [observed, schemas] = [
    await rt.ops.invoke("graph.schema", {}, sig),
    await Promise.all([...catalog.writable].map(async ([k, pf]) => [k, pf, await rt.ops.invoke(`${pf}.schema`, {}, sig)] as const)),
  ];
  const contentLanguage = rt.resolveContentLanguage?.(input.scope.graphId)?.trim() || input.contentLanguage?.trim() || "en";
  const sess = p.createSession({
    observed,
    schemas,
    contentLanguage,
    toolDescs: toolDescsOf(rt.ops),
    input: pInput,
    allowedKinds: new Set(catalog.writable.keys()),
    now: rt.now,
    readTool: readToolOf(rt.ops),
  });
  const { instructions, tools, initialMessage } = sess.task;
  const aiSess = await rt.ai.open({ requestId: req, instructions, tools, ...(pInput.budget ? { budget: pInput.budget } : {}) }, sig);
  const runSig = AbortSignal.any([sig, aiSess.signal]);
  try {
    await aiSess.run?.(initialMessage, sess.handlers, runSig);
    return await commit(sess.finish(), runSig);
  } finally {
    await aiSess.close();
  }
}
