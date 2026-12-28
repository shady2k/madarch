import {
  AiError,
  type Ai,
  type AiContextWindow,
  type AiRunEvent,
  type AiRunResult,
  type AiTool,
} from "@madarch/contract-ai";
import type * as F from "@madarch/contract-fill";
import type { Operations, RunPrincipal } from "@madarch/contract-operations";
import type { RunState } from "./executor.ts";
const INTERNAL_READ = "graph.read";
type Sess = F.FillAgentSession;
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
const ERRS: Record<string, AiError["code"]> = { cleanup_failed: "cleanup_failed", access_revoked: "access_revoked" };
const errOf = (r: AiRunResult) => ERRS[r.reason ?? ""] ?? (r.outcome === "failed" ? "provider_error" : "cancelled");
const hasStop = (r: AiRunResult) =>
  Boolean(r.usage.overshoot) || r.usage.status === "unknown" || r.outcome !== "completed";
function checkDone(r: AiRunResult, onStop: (m: string) => void, lastDenied?: string): void {
  const stop = hasStop(r) ? stopText(r) : undefined;
  if (stop) onStop(stop);
  if (lastDenied && r.outcome !== "completed") onStop(`Last denied tool: ${lastDenied}`);
  if (r.outcome !== "completed" && r.reason !== "token_budget_exceeded")
    throw new AiError(errOf(r), stop ?? "AI failed");
  if (r.usage.status === "unknown") throw new AiError("usage_unknown", stop ?? "Unknown usage", r.usage);
}
const readToolsFor = (rt: AgentRt, ops: RunState["ops"], allowedOps: ReadonlySet<string>) => {
  const names = new Set(ops.list());
  return rt.readTools
    .filter((t) => t.name !== INTERNAL_READ && names.has(t.name) && allowedOps.has(t.name) && ops.describe(t.name))
    .map((t) => ({ ...t, mode: "read" as const }));
};
const requireScoped = (s: RunState): { rp: RunPrincipal; inv: Operations["invoke"] } => {
  if (!s.runPrincipal || !s.scopedInvoke) throw new AiError("forbidden", "Agent fill requires RunPrincipal");
  return { rp: s.runPrincipal, inv: s.scopedInvoke };
};
function schemasFor(s: RunState, kinds: ReadonlySet<string>, inv: Operations["invoke"]) {
  return Promise.all(
    [...s.catalog.writable]
      .filter(([kind]) => kinds.has(kind))
      .map(async ([k, pf]) => [k, pf, await inv(`${pf}.schema`, {}, s.signal)] as const),
  );
}
export type AgentSessionOpts = {
  readonly sessionId?: string | undefined;
  readonly frontier?: readonly string[] | undefined;
  readonly handoff?: F.FillFrontierHandoff | undefined;
  readonly commitSignal?: AbortSignal | undefined;
  readonly onUsage?: RunState["usage"] | undefined;
  readonly onContextWindow?: ((contextWindow: AiContextWindow) => void) | undefined;
  readonly onTurn?: (() => void) | undefined;
  readonly onNotifyReady?: ((notify: (message: string) => Promise<void>) => void) | undefined;
  readonly onToolDenied?: ((reason: string) => void) | undefined;
};
function committedParentsFor(s: RunState, schemas: F.FillAgentSessionInput["schemas"]) {
  const prefixes = new Set<string>();
  for (const [, prefix] of schemas) {
    const schema = s.schemas.get(prefix);
    for (const dependency of schema?.dag?.dependencies ?? []) {
      for (const target of dependency.targets) prefixes.add(target);
    }
  }
  return [...s.committedByKind].flatMap(([kind, refs]) =>
    prefixes.has(s.catalog.writable.get(kind) ?? "") ? [...refs].map(([ref, id]) => ({ kind, ref, id })) : [],
  );
}
export async function runAgentSession(
  rt: AgentRt,
  s: RunState,
  i: F.FillRunInput,
  create: (input: F.FillAgentSessionInput) => Promise<F.FillAgentSession>,
  sessionOrOpts?: string | AgentSessionOpts,
): Promise<F.FillBatch> {
  const opts: AgentSessionOpts =
    typeof sessionOrOpts === "string" ? { sessionId: sessionOrOpts } : (sessionOrOpts ?? {});
  const { rp, inv } = requireScoped(s);
  if (!rt.ai) throw new AiError("provider_unavailable", "AI runtime unavailable");
  const registered = new Set(s.ops.list());
  const tools = readToolsFor(rt, s.ops, new Set(rp.allowedOperations));
  const allow = new Set(tools.map((t) => t.name));
  let lastDenied: string | undefined;
  const recordDenied = (msg: string) => {
    const trimmed = msg.trim();
    if (!trimmed) return;
    lastDenied = trimmed;
    opts.onToolDenied?.(trimmed);
  };
  const readTool = (n: string, a: unknown, sg: AbortSignal) => {
    if (!allow.has(n)) {
      const msg = `Graph read unavailable: ${registered.has(n) ? n : "unknown"}`;
      recordDenied(msg);
      return Promise.reject(new AiError("forbidden", msg));
    }
    return inv(n, a, sg).catch((err: unknown) => {
      if (err instanceof AiError && err.code === "forbidden") recordDenied(err.message);
      throw err;
    });
  };
  const kinds = new Set(i.kinds ?? s.catalog.writable.keys());
  const schemas = await schemasFor(s, kinds, inv);
  const committedParents = committedParentsFor(s, schemas);
  const sess = await create({
    ...(committedParents.length ? { committedParents } : {}),
    schemas,
    contentLanguage: rt.lang?.(i.scope.graphId) ?? "en",
    input: i,
    allowedKinds: kinds,
    now: rt.now,
    readTool,
    signal: s.signal,
    ...(opts.frontier?.length ? { frontier: opts.frontier } : {}),
    ...(opts.handoff ? { handoff: opts.handoff } : {}),
  });
  const open = {
    runId: rp.runId,
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    automationId: rp.automationId,
    goal: sess.task.instructions,
    context: {
      initialMessage: sess.task.initialMessage,
      ...(opts.frontier?.length ? { frontier: opts.frontier } : {}),
      ...(opts.handoff ? { handoff: opts.handoff } : {}),
    },
    tools,
    principal: rp,
    executeTool: (c: { tool: string; args: Readonly<Record<string, unknown>> }, sg: AbortSignal) =>
      readTool(c.tool, c.args, sg),
    onToolDenied: recordDenied,
    ...(i.budget ? { budget: i.budget } : {}),
  };
  return finish(
    await rt.ai.open(open, s.signal),
    sess,
    s.signal,
    opts.onUsage ?? s.usage,
    opts.onContextWindow,
    opts.onTurn,
    opts.onNotifyReady,
    opts.commitSignal,
    () => lastDenied,
  );
}
const isBoundaryReason = (reason: string | undefined) => reason === "context_limit_80" || reason === "max_turns";
async function finish(
  ai: Awaited<ReturnType<Ai["open"]>>,
  sess: Sess,
  sig: AbortSignal,
  capture: RunState["usage"],
  onContextWindow?: (contextWindow: AiContextWindow) => void,
  onTurn?: () => void,
  onNotifyReady?: (notify: (message: string) => Promise<void>) => void,
  commitSignal?: AbortSignal,
  getLastDenied?: () => string | undefined,
): Promise<F.FillBatch> {
  if (ai.notify && onNotifyReady) {
    const send = ai.notify.bind(ai);
    onNotifyReady((message) => send(message));
  }
  const parseSig = commitSignal ?? sig;
  const [cs, parts] = [AbortSignal.any([sig, ai.signal]), [] as string[]];
  let turnStarted = false;
  let turnOpen = false;
  let trackedTokens: number | null = null;
  let deltaSum = 0;
  let hasCumulative = false;
  const onEvent = (ev: AiRunEvent) => {
    if (ev.kind === "message" && ev.text) parts.push(ev.text);
    if (ev.kind === "tool-call" || ev.kind === "tool-update") {
      // First tool event without prior model output starts turn 1; subsequent tool events stay in the same turn.
      if (!turnStarted) {
        turnStarted = true;
        onTurn?.();
      }
      turnOpen = false;
    } else if ((ev.kind === "message" || ev.kind === "thought") && !turnOpen) {
      turnStarted = true;
      turnOpen = true;
      onTurn?.();
    }
    if (ev.kind === "usage") {
      if (ev.usage) {
        if (ev.usage.mode === "cumulative") {
          hasCumulative = true;
          trackedTokens = ev.usage.totalTokens;
        } else {
          deltaSum += ev.usage.totalTokens;
          if (!hasCumulative) trackedTokens = deltaSum;
        }
      }
      if (ev.contextWindow) onContextWindow?.(ev.contextWindow);
    }
  };
  let res: AiRunResult;
  try {
    res = await ai.run({ onEvent }, cs);
    capture?.({ status: res.usage.status, totalTokens: res.usage.totalTokens });
    if (res.usage.contextWindow) onContextWindow?.(res.usage.contextWindow);
  } catch (err) {
    // Report partial streaming usage if the run aborted before returning a final result.
    if (trackedTokens !== null) capture?.({ status: "partial", totalTokens: trackedTokens });
    if (err instanceof AiError && isBoundaryReason(err.message) && !parseSig.aborted) {
      const partialText = parts.join("");
      if (partialText.trim()) {
        await sess.handlers.onText(partialText, parseSig);
        const recovered = sess.finish();
        if (recovered.intents.length > 0 || recovered.completedKinds?.length || recovered.handoff) {
          return recovered;
        }
      }
    }
    throw err;
  } finally {
    await ai.close().catch(() => undefined);
  }
  const full = parts.join("");
  if (isBoundaryReason(res.reason) && !parseSig.aborted && full.trim()) {
    await sess.handlers.onText(full, parseSig);
    const recovered = sess.finish();
    if (recovered.intents.length > 0 || recovered.completedKinds?.length || recovered.handoff) {
      return recovered;
    }
  }
  // Apply validated batch only after successful ACP terminal while Automation signal remains alive.
  checkDone(
    res,
    (m) => {
      sess.handlers.onStop(m);
    },
    getLastDenied?.(),
  );
  if (full.trim()) await sess.handlers.onText(full, sig);
  return sess.finish();
}
