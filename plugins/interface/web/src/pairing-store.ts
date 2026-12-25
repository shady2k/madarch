import type { Auth } from "@madarch/contract-auth";

type Identity = { workspaceId: string; revision: string; ownerId: string };
const actions = ["read", "create", "update", "delete"] as const;
export function pairingStore(identity: () => Identity | undefined, auth: Auth, signal: AbortSignal) {
  const current = identity();
  if (!current) return undefined;
  const { workspaceId, ownerId } = current;
  return {
    start: (adapter: "cli" | "mcp", previous: string) =>
      auth.createPairing(signal, { adapter, ...(previous && { previous }) }),
    approve: (code: string, principalId: string, types: readonly string[]) =>
      auth.approvePairing(code, { principalId, workspaceId, name: "Paired agent", actions, types }, signal),
    revoke: (actorId: string) => auth.revokeToken(workspaceId, actorId, signal),
    async claim(claim: string) {
      const issued = await auth.claimPairing(claim, signal, workspaceId);
      if (!issued) return undefined;
      const grant = await auth.authenticate(issued.secret, "client", signal);
      if (!grant?.agentId) return undefined;
      return { token: issued.secret, actorId: grant.agentId, expiresAt: grant.expiresAt };
    },
    async authenticate(token: string) {
      const grant = await auth.authenticate(token, "client", signal);
      if (!grant?.agentId || !grant.adapter || grant.workspaceId !== workspaceId) return undefined;
      return {
        ...grant,
        ownerId,
        revision: current.revision,
        live: () => {
          const active = identity();
          return (
            !signal.aborted &&
            Date.parse(grant.expiresAt) > Date.now() &&
            active?.workspaceId === workspaceId &&
            active.ownerId === ownerId &&
            active.revision === current.revision
          );
        },
      };
    },
  };
}
