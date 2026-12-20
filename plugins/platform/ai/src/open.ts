import { AiError, type AiOpenInput, type AiProvider, type AiProviderOpenInput, type AiSession } from "@madarch/contract-ai";
import { assertAccessValid, isAccessValid, requireAccess, watchAccess } from "./access.ts";
import { resolveBudget, resolvePolicyAndDriver } from "./budget.ts";
import { executeTurn, runSessionTurns } from "./session.ts";
import { closeProvider, createSessionHandle, type SessionRuntime, type SessionState } from "./state.ts";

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

export async function openManagedSession(
  rt: SessionRuntime,
  consumerId: string,
  input: AiOpenInput,
  signal: AbortSignal,
): Promise<AiSession> {
  const snap = requireAccess(rt.host);
  const openSignal = AbortSignal.any([rt.lifecycle, snap.signal, signal]);
  assertReady(rt.host, snap, openSignal);
  const { store, policy, profileId, driver } = await resolvePolicyAndDriver(
    rt.store,
    rt.providers,
    snap.workspaceId,
    openSignal,
  );
  const budget = resolveBudget(consumerId, input.budget, policy);
  const [sessionAc, deadline] = [new AbortController(), AbortSignal.timeout(budget.timeoutMs)];
  const unsubscribe = watchAccess(rt.host, snap, () => {
    sessionAc.abort(new AiError("access_revoked", "AI access revoked"));
  });
  try {
    const sig = AbortSignal.any([openSignal, sessionAc.signal, deadline]);
    assertReady(rt.host, snap, sig);
    const provider = await openProvider(driver, { profileId, instructions: input.instructions, tools: input.tools }, sig);
    if (sig.aborted || !isAccessValid(rt.host, snap)) {
      await closeProvider(provider).catch(() => {});
      assertReady(rt.host, snap, sig);
    }
    return createSessionHandle(
      rt,
      { consumerId, requestId: input.requestId, snap, budget, store, provider, sessionAc, deadline, unsubscribe, tools: new Set(input.tools.map(({ name }) => name)) },
      executeTurn,
      runSessionTurns,
    );
  } catch (err) {
    unsubscribe();
    throw err;
  }
}
