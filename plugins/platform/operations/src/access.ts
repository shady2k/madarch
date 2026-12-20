import type { OperationScope, Principal } from "@madarch/contract-operations";
import type { CompiledOperation, OperationTable } from "./registry.ts";
export type HostAccess = {
  principal: Principal;
  workspaceId: string;
  revision: string;
  permissions: readonly string[];
  opaque: unknown;
  signal: AbortSignal;
};
type AccessChange = { readonly workspaceId?: string; readonly principalId?: string };
export interface Host {
  current(): HostAccess;
  subscribe(listener: (change?: AccessChange) => void): () => void;
}
export interface GenerationState {
  stopped: boolean;
  readonly abort: AbortController;
  readonly pluginSignal: AbortSignal;
  readonly table: OperationTable;
}
export const [ERR_NOT_FOUND, ERR_STOPPED, ERR_ABORTED] = [
  "Operation not found",
  "Operations registry stopped",
  "Aborted",
];
export const [ERR_INVALID_INPUT, ERR_FAILED] = ["Invalid input", "Operation failed"];
export const assertActive = (state: GenerationState): void => {
  if (state.stopped || state.pluginSignal.aborted) throw new Error(ERR_STOPPED);
};
const sameAccess = (a: HostAccess, b: HostAccess, s: OperationScope) =>
  a.principal.id === b.principal.id && a.revision === b.revision && (s === "app" || a.workspaceId === b.workspaceId);
const hasIdentity = (a: HostAccess, s: OperationScope) =>
  Boolean(a.principal.id && a.revision && (s === "app" || a.workspaceId));
export function readAuthorized(host: Host, perm: string, scope: OperationScope = "workspace"): HostAccess {
  let access: HostAccess;
  try {
    access = host.current();
  } catch {
    throw new Error(ERR_NOT_FOUND);
  }
  if (access.signal.aborted || !hasIdentity(access, scope) || !access.permissions.includes(perm))
    throw new Error(ERR_NOT_FOUND);
  return access;
}
export function isVisible(host: Host, state: GenerationState, entry: CompiledOperation): boolean {
  assertActive(state);
  try {
    return (readAuthorized(host, entry.permission, entry.scope), true);
  } catch {
    return false;
  }
}
const matchesChange = (a: HostAccess, scope: OperationScope, c?: AccessChange): boolean => {
  if (!c) return true;
  if (scope === "app")
    return c.principalId !== undefined ? c.principalId === a.principal.id : c.workspaceId === undefined;
  return (
    (c.workspaceId === undefined || c.workspaceId === a.workspaceId) &&
    (c.principalId === undefined || c.principalId === a.principal.id)
  );
};
type VA = [Host, GenerationState, string, OperationScope, HostAccess, AbortSignal, AbortSignal?];
export function verifyAccess(...[host, state, perm, scope, init, watchSig, callerSig]: VA): void {
  assertActive(state);
  if (watchSig.aborted || init.signal.aborted || !sameAccess(init, readAuthorized(host, perm, scope), scope))
    throw new Error(ERR_NOT_FOUND);
  if (callerSig?.aborted) throw new Error(ERR_ABORTED);
}
export function watch(host: Host, state: GenerationState, perm: string, scope: OperationScope, init: HostAccess) {
  const controller = new AbortController();
  const stop = host.subscribe((c) => {
    if (matchesChange(init, scope, c)) controller.abort(new Error(ERR_NOT_FOUND));
  });
  try {
    verifyAccess(host, state, perm, scope, init, controller.signal);
  } catch (e) {
    controller.abort(e);
  }
  return { signal: controller.signal, stop };
}
const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  (typeof v === "object" || typeof v === "function") &&
  v !== null &&
  typeof (v as { then?: unknown }).then === "function";
export async function awaitWithSignal(value: unknown, signal: AbortSignal): Promise<unknown> {
  if (!isThenable(value)) return value;
  const pending = Promise.resolve(value);
  const swallow = () => {
    void pending.catch(() => {});
  };
  if (signal.aborted) {
    swallow();
    throw new Error(ERR_ABORTED);
  }
  let onAbort = () => {};
  const aborted = new Promise<never>((_r, rej) => {
    onAbort = () => {
      rej(new Error(ERR_ABORTED));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    swallow();
  }
}
