import { AiError, type Ai, type AiSession, type AiTool } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { RunState } from "./executor.ts";
const READ = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
type Setup = F.FillAgentProducer["createSession"];
type AgentSession = Awaited<ReturnType<Setup>>;
type ReadTool = Parameters<Setup>[0]["readTool"];
type Lang = (ws: string) => string | undefined;
export type AgentRt = { ai: Ai | undefined; now: () => string; lang: Lang | undefined; readTools: readonly AiTool[] };
type Commit<R> = (b: F.FillBatch, sig: AbortSignal) => Promise<R>;
export async function runAgentFill<R>(
  rt: AgentRt,
  s: RunState,
  p: F.FillAgentProducer,
  i: F.FillRunInput,
  fn: Commit<R>,
) {
  if (!rt.ai) throw new AiError("provider_unavailable", "AI runtime unavailable");
  const { ops, signal } = s;
  const names = new Set(ops.list());
  const tools = rt.readTools.filter(({ name }) => READ.has(name) && names.has(name) && ops.describe(name));
  const allowed = new Set(tools.map(({ name }) => name));
  const denied = () => Promise.reject(new AiError("forbidden", "Graph read unavailable"));
  const readTool: ReadTool = (name, input, sig) => (allowed.has(name) ? ops.invoke(name, input, sig) : denied());
  const schemas = await Promise.all(
    [...s.catalog.writable].map(async ([k, pf]) => [k, pf, await ops.invoke(`${pf}.schema`, {}, signal)] as const),
  );
  const sess = await p.createSession({
    schemas,
    contentLanguage: rt.lang?.(i.scope.graphId) ?? "en",
    input: i,
    allowedKinds: new Set(s.catalog.writable.keys()),
    now: rt.now,
    readTool,
    signal,
  });
  const config = { requestId: i.requestId ?? "", instructions: sess.task.instructions, tools };
  const ai = await rt.ai.open(i.budget ? { ...config, budget: i.budget } : config, signal);
  return finishAgent({ ai, sess, readTool, signal }, fn);
}
type Dispatch = { ai: AiSession; sess: AgentSession; readTool: ReadTool; signal: AbortSignal };
async function finishAgent<R>({ ai, sess, readTool, signal }: Dispatch, fn: Commit<R>) {
  try {
    const sig = AbortSignal.any([signal, ai.signal]);
    if (typeof ai.run !== "function") throw new AiError("provider_error", "Incompatible AI session");
    const onToolCall = (_id: string, n: string, a: unknown, sg: AbortSignal) => readTool(n, a, sg);
    await ai.run(sess.task.initialMessage, { ...sess.handlers, onToolCall }, sig);
    return await fn(sess.finish(), sig);
  } finally {
    await ai.close().catch(() => {});
  }
}
