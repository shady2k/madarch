import { AiError, type Ai, type AiTool } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { RunState } from "./executor.ts";
const READ = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
type Lang = ((ws: string) => string | undefined) | undefined;
export type AgentRt = { ai: Ai | undefined; now: () => string; lang: Lang; readTools: readonly AiTool[] };
type Commit<R> = (b: F.FillBatch, sig: AbortSignal) => Promise<R>;
export async function runAgentFill<R>(rt: AgentRt, s: RunState, p: F.FillAgentProducer, i: F.FillRunInput, fn: Commit<R>) {
  if (!rt.ai) throw new AiError("provider_unavailable", "AI runtime unavailable");
  const { ops, signal } = s;
  const names = new Set(ops.list());
  const tools = rt.readTools.filter(({ name }) => READ.has(name) && names.has(name) && ops.describe(name));
  const allowed = new Set(tools.map(({ name }) => name));
  const readTool = (name: string, input: unknown, sig: AbortSignal) =>
    allowed.has(name) ? ops.invoke(name, input, sig) : Promise.reject(new AiError("forbidden", "Graph read unavailable"));
  const schemas = await Promise.all(
    [...s.catalog.writable].map(async ([k, pf]) => [k, pf, await ops.invoke(`${pf}.schema`, {}, signal)] as const),
  );
  const sess = await p.createSession({ schemas, contentLanguage: rt.lang?.(i.scope.graphId) ?? "en",
    input: i, allowedKinds: new Set(s.catalog.writable.keys()), now: rt.now, readTool, signal });
  const { instructions, initialMessage } = sess.task;
  const ai = await rt.ai.open({ requestId: i.requestId ?? "", instructions, tools, ...(i.budget ? { budget: i.budget } : {}) }, signal);
  try {
    const sig = AbortSignal.any([signal, ai.signal]);
    if (typeof ai.run !== "function") throw new AiError("provider_error", "Incompatible AI session");
    await ai.run(initialMessage, { ...sess.handlers, onToolCall: (_id, name, args, sg) => readTool(name, args, sg) }, sig);
    return await fn(sess.finish(), sig);
  } finally {
    // Cleanup must not replace a paid-turn error or an authoritative write receipt.
    await Promise.resolve().then(() => ai.close()).catch(() => {});
  }
}
