import { resolveBudget, resolvePolicyAndDriver, type ObsCfg } from "@madarch/ai-run-support";
import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
import { isAccessValid, requireAccess, watchAccess, type AccessSnapshot, type AiHost } from "./access.ts";
import { createToolGateway, validatePrincipal } from "./grant.ts";
import { checkReady, closeP, wrapSession, type SessionRuntime } from "./session.ts";
const openDriver = (d: A.AiProvider, i: A.AiProviderOpenInput, sig: AbortSignal) =>
  d.open(i, sig).catch((e: unknown) => {
    if (sig.aborted) throw new AiError("cancelled", "AI provider open cancelled");
    throw e instanceof AiError && e.code === "provider_unavailable"
      ? e
      : new AiError("provider_error", "AI provider open failed");
  });
const watchRun = (host: AiHost, snap: AccessSnapshot, base: AbortSignal, ms: number) => {
  const ac = new AbortController();
  const off = watchAccess(host, snap, () => {
    ac.abort(new AiError("access_revoked", "AI access changed"));
  });
  const tm = setTimeout(() => {
    ac.abort(new AiError("cancelled", "AI session timeout"));
  }, ms).unref();
  return {
    ac,
    sig: AbortSignal.any([base, ac.signal]),
    stop: () => {
      clearTimeout(tm);
      off();
    },
  };
};
export type { ObsCfg };
export async function openManagedSession(
  rt: SessionRuntime,
  cid: string,
  i: A.AiOpenInput,
  sigIn: AbortSignal,
): Promise<A.AiSession> {
  const snap = requireAccess(rt.host);
  const base = AbortSignal.any([rt.lifecycle, snap.signal, sigIn]);
  checkReady(rt.host, snap, base);
  const { store, policy, profileId, driver } = await resolvePolicyAndDriver(rt, snap.workspaceId, base);
  const budget = resolveBudget(i.budget, policy);
  const grant = createToolGateway(rt.host, snap, validatePrincipal(i, snap), i.tools, i.executeTool, i.onToolDenied);
  const w = watchRun(rt.host, snap, base, budget.timeoutMs);
  try {
    checkReady(rt.host, snap, w.sig);
    const provider = await openDriver(
      driver,
      {
        runId: i.sessionId ?? i.runId,
        profileId,
        ...(policy.model ? { model: policy.model } : {}),
        ...(policy.thoughtLevel ? { thoughtLevel: policy.thoughtLevel } : {}),
        goal: i.goal,
        context: i.context ?? {},
        tools: i.tools,
        budget,
        mcpGrant: grant,
      },
      w.sig,
    );
    await verifyOpened(rt.host, snap, w.sig, grant, provider);
    return wrapSession({ rt, cid, i, snap, store, budget, provider, grant, sig: w.sig, ac: w.ac, stop: w.stop });
  } catch (e) {
    grant.revoke();
    w.stop();
    throw e;
  }
}

async function verifyOpened(
  host: AiHost,
  snap: AccessSnapshot,
  sig: AbortSignal,
  grant: ReturnType<typeof createToolGateway>,
  provider: A.AiProviderSession,
): Promise<void> {
  if (sig.aborted || !isAccessValid(host, snap)) {
    grant.revoke();
    await closeP(provider).catch(() => undefined);
    checkReady(host, snap, sig);
  }
}
