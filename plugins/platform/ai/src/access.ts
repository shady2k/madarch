import { AiError } from "@madarch/contract-ai";

export interface AiHostAccess {
  readonly principal: { readonly id: string };
  readonly workspaceId: string;
  readonly revision: string;
  readonly permissions: readonly string[];
  readonly signal: AbortSignal;
}

export interface AiHost {
  current(): AiHostAccess;
  subscribe(listener: (change?: { readonly workspaceId?: string; readonly principalId?: string }) => void): () => void;
}

export interface AccessSnapshot {
  readonly signal: AbortSignal;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly revision: string;
}

const AI_PERMISSION = "ai.use";

export function requireAccess(host: AiHost): AccessSnapshot {
  const cur = host.current();
  if (!cur.principal.id.trim() || !cur.workspaceId.trim() || !cur.revision.trim()) {
    throw new AiError("forbidden", "Active workspace and principal required for AI");
  }
  if (!cur.permissions.includes(AI_PERMISSION)) {
    throw new AiError("forbidden", "Missing ai.use permission");
  }
  return Object.freeze({
    signal: cur.signal,
    workspaceId: cur.workspaceId,
    principalId: cur.principal.id,
    revision: cur.revision,
  });
}

export function isAccessValid(host: AiHost, snap: AccessSnapshot): boolean {
  const cur = host.current();
  return (
    cur.workspaceId === snap.workspaceId &&
    cur.principal.id === snap.principalId &&
    cur.revision === snap.revision &&
    cur.permissions.includes(AI_PERMISSION) &&
    !snap.signal.aborted &&
    !cur.signal.aborted
  );
}

export function assertAccessValid(host: AiHost, snap: AccessSnapshot): void {
  if (!isAccessValid(host, snap)) {
    throw new AiError("access_revoked", "AI access or workspace changed");
  }
}

export function watchAccess(host: AiHost, snap: AccessSnapshot, onRevoked: () => void): () => void {
  return host.subscribe(() => {
    if (!isAccessValid(host, snap)) onRevoked();
  });
}
