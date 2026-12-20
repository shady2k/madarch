import type { OperationContext, OperationScope, Principal } from "@madarch/contract-operations";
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
  stopped: boolean;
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
  if (state.stopped || state.pluginSignal.aborted) throw new Error(ERR_STOPPED);
}
const sameAccess = (a: HostAccess, b: HostAccess, scope: OperationScope): boolean =>
  a.principal.id === b.principal.id &&
  a.revision === b.revision &&
  (scope === "app" || a.workspaceId === b.workspaceId);
const hasIdentity = (a: HostAccess, scope: OperationScope): boolean =>
  Boolean(a.principal.id && a.revision && (scope === "app" || a.workspaceId));
export function readAuthorized(host: Host, permission: string, scope: OperationScope = "workspace"): HostAccess {
  let access: HostAccess;
  try {
    access = host.current();
  } catch {
    throw new Error(ERR_NOT_FOUND);
  }
  if (access.signal.aborted || !hasIdentity(access, scope) || !access.permissions.includes(permission))
    throw new Error(ERR_NOT_FOUND);
  return access;
}
function matchesChange(access: HostAccess, scope: OperationScope, change?: AccessChange): boolean {
  if (!change) return true;
  const principalOk = change.principalId === undefined || change.principalId === access.principal.id;
  if (scope === "app") return change.principalId !== undefined ? principalOk : change.workspaceId === undefined;
  return principalOk && (change.workspaceId === undefined || change.workspaceId === access.workspaceId);
}
export function verifyAccess(
  host: Host,
  state: GenerationState,
  perm: string,
  scope: OperationScope,
  initial: HostAccess,
  watcherSignal: AbortSignal,
  callerSignal?: AbortSignal,
): void {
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
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(new Error(ERR_ABORTED));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function toContext(
  a: HostAccess,
  signal: AbortSignal,
  describeWorkspaceReads: NonNullable<OperationContext["describeWorkspaceReads"]>,
): OperationContext {
  return Object.freeze({
    principal: Object.freeze({ id: a.principal.id }),
    workspaceId: a.workspaceId,
    revision: a.revision,
    opaque: a.opaque,
    signal,
    describeWorkspaceReads,
  });
}
