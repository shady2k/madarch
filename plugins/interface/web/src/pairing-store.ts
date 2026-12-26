import type { Auth, AuthGrant } from "@madarch/contract-auth";

type Identity = { workspaceId: string; revision: string; ownerId: string };
const actions = ["read", "create", "update", "delete"] as const;

function claimer(auth: Auth, signal: AbortSignal, workspaceId: string) {
  return async (claim: string) => {
    const issued = await auth.claimPairing(claim, signal, workspaceId);
    if (!issued) return undefined;
    const grant = await auth.authenticate(issued.secret, "client", signal);
    if (!grant?.agentId) return undefined;
    return { token: issued.secret, actorId: grant.agentId, expiresAt: grant.expiresAt };
  };
}

function liveGuard(
  grant: AuthGrant & { readonly agentId: string },
  identity: () => Identity | undefined,
  signal: AbortSignal,
  current: Identity,
) {
  return () => {
    const active = identity();
    return (
      !signal.aborted &&
      Date.parse(grant.expiresAt) > Date.now() &&
      active?.workspaceId === current.workspaceId &&
      active.ownerId === current.ownerId &&
      active.revision === current.revision
    );
  };
}

function authenticator(auth: Auth, signal: AbortSignal, identity: () => Identity | undefined, current: Identity) {
  return async (token: string) => {
    const grant = await auth.authenticate(token, "client", signal);
    if (!grant?.agentId || !grant.adapter || grant.workspaceId !== current.workspaceId) return undefined;
    return {
      ...grant,
      ownerId: current.ownerId,
      revision: current.revision,
      live: liveGuard({ ...grant, agentId: grant.agentId }, identity, signal, current),
    };
  };
}

export function pairingStore(identity: () => Identity | undefined, auth: Auth, signal: AbortSignal) {
  const current = identity();
  if (!current) return undefined;
  const { workspaceId } = current;
  return {
    start: (adapter: "cli" | "mcp", previous: string, name?: string, types?: readonly string[]) =>
      auth.createPairing(signal, {
        adapter,
        workspaceId,
        actions: [...actions],
        ...(types?.length ? { types: [...types] } : {}),
        ...(previous && { previous }),
        ...(name?.trim() && { name: name.trim() }),
      }),
    approve: (code: string, principalId: string, types: readonly string[], name: string) =>
      auth.approvePairing(code, { principalId, workspaceId, name, actions, types }, signal),
    reject: (code: string, principalId: string) => auth.rejectPairing(code, principalId, signal, workspaceId),
    hint: async (code: string) => (await auth.pairingHint?.(code, signal)) ?? "",
    list: () => auth.listTokens(workspaceId, signal),
    revoke: (id: string) => auth.revokeToken(workspaceId, id, signal),
    decision: (claim: string) => auth.pairingDecision?.(claim, workspaceId, signal),
    workspaceId,
    claim: claimer(auth, signal, workspaceId),
    authenticate: authenticator(auth, signal, identity, current),
  };
}
