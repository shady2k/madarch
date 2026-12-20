import type { Ai } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { RunState } from "./executor.ts";
const READ = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
export type AgentRt = { ops: Operations; ai: Ai | undefined; now: () => string; lang: ((ws: string) => string | undefined) | undefined };
type Commit<R> = (b: F.FillBatch, sig: AbortSignal) => Promise<R>;
const readTool = (ops: Operations) => (n: string, a: unknown, sg: AbortSignal) =>
  READ.has(n) ? ops.invoke(n, a, sg) : Promise.reject(new Error(`Invalid tool: ${n}`));
export async function runAgentFill<R>(rt: AgentRt, s: RunState, p: F.FillAgentProducer, i: F.FillRunInput, commit: Commit<R>): Promise<R> {
  if (!rt.ai) throw new Error("AI runtime unavailable");
  const { signal: sig } = s;
  const { ops, now } = rt;
  const schemas = await Promise.all([...s.catalog.writable].map(async ([k, pf]) => [k, pf, await ops.invoke(`${pf}.schema`, {}, sig)] as const));
  const inst = new Set(ops.list());
  const toolDescs = Object.fromEntries([...READ].filter((n) => inst.has(n)).map((n) => [n, ops.describe(n)?.description ?? ""]));
  const contentLanguage = rt.lang?.(i.scope.graphId)?.trim() || i.contentLanguage?.trim() || "en";
  const sess = await p.createSession({
    schemas, contentLanguage, toolDescs, input: i,
    allowedKinds: new Set(s.catalog.writable.keys()), now, readTool: readTool(ops), signal: sig,
  });
  const aiSess = await rt.ai.open({ requestId: i.requestId ?? "", ...sess.task, ...(i.budget ? { budget: i.budget } : {}) }, sig);
  const runSig = AbortSignal.any([sig, aiSess.signal]);
  try {
    await aiSess.run?.(sess.task.initialMessage, sess.handlers, runSig);
    return await commit(sess.finish(), runSig);
  } finally {
    await aiSess.close();
  }
}
