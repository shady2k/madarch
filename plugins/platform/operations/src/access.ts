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
export const [ERR_NOT_FOUND, ERR_STOPPED, ERR_ABORTED] = [
  "Operation not found",
  "Operations registry stopped",
  "Aborted",
];
export const [ERR_INVALID_INPUT, ERR_FAILED] = ["Invalid input", "Operation failed"];
export const assertActive = (state: GenerationState): void => {
  if (state.abort.signal.aborted || state.pluginSignal.aborted) throw new Error(ERR_STOPPED);
};
const sameAccess = (a: HostAccess, b: HostAccess, s: OperationScope) =>
  a.principal.id === b.principal.id && a.revision === b.revision && (s === "app" || a.workspaceId === b.workspaceId);
const hasId = (a: HostAccess, s: OperationScope) =>
  Boolean(a.principal.id && a.revision && (s === "app" || a.workspaceId));
export function readAuthorized(host: Host, perm: string, scope: OperationScope = "workspace"): HostAccess {
  try {
    const a = host.current();
    if (!a.signal.aborted && hasId(a, scope) && a.permissions.includes(perm)) return a;
  } catch {
    throw new Error(ERR_NOT_FOUND);
  }
  throw new Error(ERR_NOT_FOUND);
}
function matchesChange(a: HostAccess, scope: OperationScope, c?: AccessChange): boolean {
  if (!c) return true;
  const pOk = c.principalId === undefined || c.principalId === a.principal.id;
  if (scope === "app") return c.principalId !== undefined ? pOk : c.workspaceId === undefined;
  return pOk && (c.workspaceId === undefined || c.workspaceId === a.workspaceId);
}
type CheckArgs = [Host, GenerationState, string, OperationScope, HostAccess, AbortSignal];
export function verifyAccess(...[host, state, perm, scope, init, wSig]: CheckArgs): void {
  assertActive(state);
  if (wSig.aborted || init.signal.aborted || !sameAccess(init, readAuthorized(host, perm, scope), scope))
    throw new Error(ERR_NOT_FOUND);
}
export function watch(host: Host, scope: OperationScope, initial: HostAccess) {
  const ac = new AbortController();
  const stop = host.subscribe((c) => {
    if (matchesChange(initial, scope, c)) ac.abort(new Error(ERR_NOT_FOUND));
  });
  return { signal: ac.signal, stop };
}
export async function awaitWithSignal(v: unknown, sig: AbortSignal): Promise<unknown> {
  if (
    v === null ||
    (typeof v !== "object" && typeof v !== "function") ||
    typeof (v as PromiseLike<unknown>).then !== "function"
  )
    return v;
  const pending = Promise.resolve(v);
  void pending.catch(() => {});
  if (sig.aborted) throw new Error(ERR_ABORTED);
  const { promise: ab, reject } = Promise.withResolvers<never>();
  const onAbort = () => {
    reject(new Error(ERR_ABORTED));
  };
  sig.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([pending, ab]);
  } finally {
    sig.removeEventListener("abort", onAbort);
  }
}
