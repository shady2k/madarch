import { AiError, type Ai, type AiRunEvent, type AiRunResult, type AiTool } from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { RunState } from "./executor.ts";
const READ = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
type Sess = Awaited<ReturnType<F.FillAgentProducer["createSession"]>>;
export type AgentRt = {
  ai?: Ai | undefined;
  now: () => string;
  lang?: ((w: string) => string | undefined) | undefined;
  readTools: readonly AiTool[];
};
const stopText = (r: AiRunResult) =>
  r.usage.overshoot
    ? `AI token budget exceeded (overshoot ${String(r.usage.overshoot)})`
    : r.reason === "token_budget_exceeded"
      ? "AI token budget exceeded"
      : r.usage.status === "unknown"
        ? "AI provider did not report token usage"
        : (r.reason ?? r.outcome);
const errOf = (r: AiRunResult) =>
  r.outcome === "failed"
    ? r.reason === "cleanup_failed"
      ? "cleanup_failed"
      : "provider_error"
    : r.reason === "access_revoked"
      ? "access_revoked"
      : "cancelled";
const hasProblem = (r: AiRunResult) =>
  Boolean(r.usage.overshoot) || r.usage.status === "unknown" || r.outcome !== "completed";
function checkDone(r: AiRunResult, onStop: (m: string) => void): void {
  const stop = hasProblem(r) ? stopText(r) : undefined;
  if (stop) onStop(stop);
  if (r.outcome !== "completed" && r.reason !== "token_budget_exceeded")
    throw new AiError(errOf(r), stop ?? "AI failed");
  if (r.usage.status === "unknown") throw new AiError("usage_unknown", stop ?? "Unknown usage", r.usage);
}
const readToolsFor = (rt: AgentRt, ops: RunState["ops"]) => {
  const names = new Set(ops.list());
  return rt.readTools
    .filter((t) => READ.has(t.name) && names.has(t.name) && ops.describe(t.name))
    .map((t) => ({ ...t, mode: "read" as const }));
};
const openInputOf = (
  s: RunState,
  i: F.FillRunInput,
  sess: Sess,
  tools: readonly AiTool[],
  executeTool: (c: { tool: string; args: Readonly<Record<string, unknown>> }, sg: AbortSignal) => Promise<unknown>,
) => {
  const rp = s.runPrincipal;
  return {
    runId: rp?.runId ?? i.requestId ?? `fill-${crypto.randomUUID()}`,
    automationId: rp?.automationId ?? "fill.agent",
    goal: sess.task.instructions,
    context: { initialMessage: sess.task.initialMessage },
    tools,
    executeTool,
    ...(rp ? { principal: rp } : {}),
    ...(i.budget ? { budget: i.budget } : {}),
  };
};
export async function runAgentFill<R>(
  rt: AgentRt,
  s: RunState,
  p: F.FillAgentProducer,
  i: F.FillRunInput,
  fn: (b: F.FillBatch, sg: AbortSignal) => Promise<R>,
) {
  if (!rt.ai) throw new AiError("provider_unavailable", "AI runtime unavailable");
  const tools = readToolsFor(rt, s.ops);
  const allow = new Set(tools.map((t) => t.name));
  const readTool = (n: string, a: unknown, sg: AbortSignal) =>
    allow.has(n) ? s.ops.invoke(n, a, sg) : Promise.reject(new AiError("forbidden", "Graph read unavailable"));
  const schemas = await Promise.all(
    [...s.catalog.writable].map(async ([k, pf]) => [k, pf, await s.ops.invoke(`${pf}.schema`, {}, s.signal)] as const),
  );
  const sess = await p.createSession({
    schemas,
    contentLanguage: rt.lang?.(i.scope.graphId) ?? "en",
    input: i,
    allowedKinds: new Set(s.catalog.writable.keys()),
    now: rt.now,
    readTool,
    signal: s.signal,
  });
  const executeTool = (c: { tool: string; args: Readonly<Record<string, unknown>> }, sg: AbortSignal) =>
    readTool(c.tool, c.args, sg);
  const open = openInputOf(s, i, sess, tools, executeTool);
  return finish(await rt.ai.open(open, s.signal), sess, s.signal, fn);
}
async function finish<R>(
  ai: Awaited<ReturnType<Ai["open"]>>,
  sess: Sess,
  sig: AbortSignal,
  fn: (b: F.FillBatch, s: AbortSignal) => Promise<R>,
) {
  const [cs, parts] = [AbortSignal.any([sig, ai.signal]), [] as string[]];
  const onEvent = (ev: AiRunEvent) => {
    if (ev.kind === "message" && ev.text) parts.push(ev.text);
  };
  try {
    const res = await ai.run({ onEvent }, cs);
    for (const m of parts) await sess.handlers.onText(m, sig);
    checkDone(res, (m) => {
      sess.handlers.onStop(m);
    });
    return await fn(sess.finish(), sig);
  } finally {
    await ai.close().catch(() => undefined);
  }
}
