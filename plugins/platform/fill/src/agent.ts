import type { Ai } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { KindCatalog } from "./plan.ts";

const READ_TOOLS = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);

export async function runAgentFill<R>(
  rt: { ai: Ai | undefined; ops: Operations; now: () => string; resolveContentLanguage: ((ws: string) => string | undefined) | undefined },
  catalog: KindCatalog,
  p: F.FillAgentProducer,
  input: F.FillRunInput,
  pInput: F.FillProducerInput,
  req: string,
  sig: AbortSignal,
  commit: (b: F.FillBatch, s: AbortSignal) => Promise<R>,
): Promise<R> {
  if (!rt.ai) throw new Error("AI runtime unavailable");
  const observed = await rt.ops.invoke("graph.schema", {}, sig);
  const schemas = await Promise.all([...catalog.writable].map(async ([k, pf]) => [k, pf, await rt.ops.invoke(`${pf}.schema`, {}, sig)] as const));
  const toolDescs = Object.fromEntries(rt.ops.list().filter((n) => READ_TOOLS.has(n)).map((n) => [n, rt.ops.describe(n)?.description ?? ""]));
  const readTool = (n: string, a: unknown, sg: AbortSignal) => (READ_TOOLS.has(n) ? rt.ops.invoke(n, a, sg) : Promise.reject(new Error(`Invalid tool: ${n}`)));
  const contentLanguage = rt.resolveContentLanguage?.(input.scope.graphId)?.trim() || input.contentLanguage?.trim() || "en";
  const sess = p.createSession({ observed, schemas, contentLanguage, toolDescs, input: pInput, allowedKinds: new Set(catalog.writable.keys()), now: rt.now, readTool });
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
