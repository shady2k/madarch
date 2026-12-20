import {
  AiError,
  type AiOpenInput,
  type AiProvider,
  type AiProviderOpenInput,
  type AiSession,
} from "@madarch/contract-ai";
import { assertAccessValid, isAccessValid, requireAccess, watchAccess } from "./access.ts";
import { resolveBudget, resolvePolicyAndDriver } from "./budget.ts";
import { executeTurn, runSessionTurns } from "./session.ts";
import { closeProvider, type SessionRuntime, type SessionState } from "./state.ts";
function assertReady(host: SessionRuntime["host"], snap: SessionState["snap"], signal: AbortSignal): void {
  assertAccessValid(host, snap);
  if (signal.aborted) throw new AiError("cancelled", "AI session cancelled");
}
async function openProvider(driver: AiProvider, input: AiProviderOpenInput, signal: AbortSignal) {
  try {
    return await driver.open(input, signal);
  } catch (err) {
    if (signal.aborted) throw new AiError("cancelled", "AI provider open cancelled");
    if (err instanceof AiError && err.code === "provider_unavailable")
      throw new AiError(err.code, "AI provider unavailable");
    throw new AiError("provider_error", "AI provider open failed");
  }
}
function assertOpen(rt: SessionRuntime, snap: SessionState["snap"], sig: AbortSignal, ms: number) {
  const ac = new AbortController();
  const revoke = () => {
    ac.abort();
  };
  const off = watchAccess(rt.host, snap, revoke);
  const timer = setTimeout(revoke, ms).unref();
  const cleanup = () => {
    clearTimeout(timer);
    off();
  };
  return { ac, cleanup, signal: AbortSignal.any([sig, ac.signal]) };
}
export async function openManagedSession(
  rt: SessionRuntime,
  consumerId: string,
  input: AiOpenInput,
  signal: AbortSignal,
): Promise<AiSession> {
  const snap = requireAccess(rt.host);
  const openSignal = AbortSignal.any([rt.lifecycle, snap.signal, signal]);
  assertReady(rt.host, snap, openSignal);
  const { store, policy, profileId, driver } = await resolvePolicyAndDriver(rt, snap.workspaceId, openSignal);
  const budget = resolveBudget(input.budget, policy);
  const { ac, cleanup, signal: sig } = assertOpen(rt, snap, openSignal, budget.timeoutMs);
  try {
    assertReady(rt.host, snap, sig);
    const provider = await openProvider(
      driver,
      { profileId, instructions: input.instructions, tools: input.tools },
      sig,
    );
    if (sig.aborted || !isAccessValid(rt.host, snap)) {
      await closeProvider(provider).catch(() => {});
      assertReady(rt.host, snap, sig);
    }
    const tools = new Set(input.tools.map(({ name }) => name));
    const identity = { consumerId, requestId: input.requestId, snap };
    const counters = { turnsUsed: 0, tokensUsed: 0, stopped: false, closed: false };
    const st = { ...identity, ...counters, host: rt.host, budget, store, provider, signal: sig, tools };
    return sessionHandle(st, ac, cleanup);
  } catch (err) {
    cleanup();
    throw err;
  }
}
function sessionHandle(st: SessionState, ac: AbortController, cleanup: () => void): AiSession {
  return {
    signal: st.signal,
    turn: (input, signal) => executeTurn(st, input, signal),
    run: (text, handlers, signal) => runSessionTurns(st, text, handlers, signal),
    async close() {
      if (st.closed) return;
      st.closed = true;
      cleanup();
      ac.abort(new AiError("cancelled", "AI session closed"));
      await closeProvider(st.provider);
    },
  };
}
