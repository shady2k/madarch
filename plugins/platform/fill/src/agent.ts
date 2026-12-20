import type { Ai } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations } from "@madarch/contract-operations";
import type { RunState } from "./executor.ts";
const READ = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
type Lang = ((ws: string) => string | undefined) | undefined;
export type AgentRt = { ops: Operations; ai: Ai | undefined; now: () => string; lang: Lang };
type Commit<R> = (b: F.FillBatch, sig: AbortSignal) => Promise<R>;
const readTool = (ops: Operations) => (n: string, a: unknown, sg: AbortSignal) =>
  READ.has(n) ? ops.invoke(n, a, sg) : Promise.reject(new Error(`Invalid tool: ${n}`));
const langOf = (rt: AgentRt, i: F.FillRunInput) =>
  rt.lang?.(i.scope.graphId)?.trim() || i.contentLanguage?.trim() || "en";
type Ag = F.FillAgentProducer;
export async function runAgentFill<R>(rt: AgentRt, s: RunState, p: Ag, i: F.FillRunInput, fn: Commit<R>): Promise<R> {
  if (!rt.ai) throw new Error("AI runtime unavailable");
  const [{ signal: sig }, { ops, now }] = [s, rt];
  const schemas = await Promise.all(
    [...s.catalog.writable].map(async ([k, pf]) => [k, pf, await ops.invoke(`${pf}.schema`, {}, sig)] as const),
  );
  const inst = new Set(ops.list());
  const toolDescs = Object.fromEntries(
    [...READ].filter((n) => inst.has(n)).map((n) => [n, ops.describe(n)?.description ?? ""]),
  );
  const sess = await p.createSession({
    schemas,
    contentLanguage: langOf(rt, i),
    toolDescs,
    input: i,
    allowedKinds: new Set(s.catalog.writable.keys()),
    now,
    readTool: readTool(ops),
    signal: sig,
  });
  const openIn = { requestId: i.requestId ?? "", ...sess.task, ...(i.budget ? { budget: i.budget } : {}) };
  const aiSess = await rt.ai.open(openIn, sig);
  const runSig = AbortSignal.any([sig, aiSess.signal]);
  try {
    await aiSess.run?.(sess.task.initialMessage, sess.handlers, runSig);
    return await fn(sess.finish(), runSig);
  } finally {
    await aiSess.close();
  }
}
