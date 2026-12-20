import type { OperationScope, Principal } from "@madarch/contract-operations";
import type { OperationTable } from "./registry.ts";
export interface HostAccess {
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly permissions: readonly string[];
  readonly opaque: unknown;
  readonly signal: AbortSignal;
}
type AccessChange = { readonly workspaceId?: string; readonly principalId?: string };
export interface Host {
  current(): HostAccess;
  subscribe(listener: (change?: AccessChange) => void): () => void;
}
export interface GenerationState {
  readonly abort: AbortController;
  readonly pluginSignal: AbortSignal;
  readonly table: OperationTable;
}
export const ERR_NOT_FOUND = "Operation not found";
export const ERR_STOPPED = "Operations registry stopped";
const ERR_ABORTED = "Aborted";
export const ERR_INVALID_INPUT = "Invalid input";
export const ERR_FAILED = "Operation failed";
export function assertActive(state: GenerationState): void {
  if (state.abort.signal.aborted || state.pluginSignal.aborted) throw new Error(ERR_STOPPED);
}
const sameAccess = (a: HostAccess, b: HostAccess, scope: OperationScope): boolean =>
  a.principal.id === b.principal.id &&
  a.revision === b.revision &&
  (scope === "app" || a.workspaceId === b.workspaceId);
const hasIdentity = (a: HostAccess, scope: OperationScope): boolean =>
  Boolean(a.principal.id && a.revision && (scope === "app" || a.workspaceId));
export function readAuthorized(host: Host, permission: string, scope: OperationScope = "workspace"): HostAccess {
  try {
    const access = host.current();
    if (!access.signal.aborted && hasIdentity(access, scope) && access.permissions.includes(permission)) return access;
  } catch {
    throw new Error(ERR_NOT_FOUND);
  }
  throw new Error(ERR_NOT_FOUND);
}
function matchesChange(access: HostAccess, scope: OperationScope, change?: AccessChange): boolean {
  if (!change) return true;
  const principalOk = change.principalId === undefined || change.principalId === access.principal.id;
  if (scope === "app") return change.principalId !== undefined ? principalOk : change.workspaceId === undefined;
  return principalOk && (change.workspaceId === undefined || change.workspaceId === access.workspaceId);
}
type AccessCheck = [Host, GenerationState, string, OperationScope, HostAccess, AbortSignal, AbortSignal?];
export function verifyAccess(...[host, state, perm, scope, initial, watcherSignal, callerSignal]: AccessCheck): void {
  assertActive(state);
  if (watcherSignal.aborted || initial.signal.aborted) throw new Error(ERR_NOT_FOUND);
  if (!sameAccess(initial, readAuthorized(host, perm, scope), scope)) throw new Error(ERR_NOT_FOUND);
  if (callerSignal?.aborted) throw new Error(ERR_ABORTED);
}
export function watch(host: Host, state: GenerationState, perm: string, scope: OperationScope, initial: HostAccess) {
  const controller = new AbortController();
  const stop = host.subscribe((change) => {
    if (matchesChange(initial, scope, change)) controller.abort(new Error(ERR_NOT_FOUND));
  });
  try {
    verifyAccess(host, state, perm, scope, initial, controller.signal);
  } catch (error) {
    controller.abort(error);
  }
  return { signal: controller.signal, stop };
}
const isPromiseLike = (v: unknown): v is PromiseLike<unknown> =>
  v !== null && (typeof v === "object" || typeof v === "function") && "then" in v && typeof v.then === "function";
export async function awaitWithSignal(value: unknown, signal: AbortSignal): Promise<unknown> {
  if (!isPromiseLike(value)) return value;
  const pending = Promise.resolve(value);
  void pending.catch(() => {});
  if (signal.aborted) throw new Error(ERR_ABORTED);
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => {
    reject(new Error(ERR_ABORTED));
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
