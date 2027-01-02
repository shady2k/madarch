import {
  attachCallerValidationIssues,
  PublicOperationError,
  readCallerValidationIssues,
  readOperationValidationIssues,
} from "@madarch/contract-operations";
import type { Actor, Via } from "@madarch/contract-audit";
import { awaitWithSignal } from "@madarch/operation-scope";
import type {
  OperationContext,
  OperationScope,
  OperationSpec,
  Operations,
  Principal,
} from "@madarch/contract-operations";
import type { CompiledOperation, OperationTable } from "./registry.ts";
export interface HostAccess {
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly permissions: readonly string[];
  readonly clientRights?: Readonly<{ actions: readonly string[]; types: readonly string[] }> | undefined;
  readonly actor?: Actor | undefined;
  readonly via?: Via | undefined;
  readonly issuedBy?: string | undefined;
  readonly opaque: OperationContext["opaque"];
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
export const watchScope = (watcher: { signal: AbortSignal }, scope?: { onRevoked: () => void }) => {
  if (!scope) return;
  if (watcher.signal.aborted) scope.onRevoked();
  else watcher.signal.addEventListener("abort", scope.onRevoked, { once: true });
};
export async function parseInput(
  parse: CompiledOperation["parse"],
  input: Parameters<OperationSpec["handler"]>[0],
  sig: AbortSignal,
  check: () => void,
  assertInput?: (input: Parameters<CompiledOperation["parse"]>[0]) => void,
) {
  try {
    assertInput?.(input);
    return await awaitWithSignal(parse(input), sig);
  } catch (error) {
    check();
    const issues = readOperationValidationIssues(error);
    if (issues) {
      const summary = [...new Set(issues.map((issue) => issue.message))].join("; ");
      const publicError = new PublicOperationError("validation", `Invalid input: ${summary}`, issues);
      const callerIssues = readCallerValidationIssues(error);
      if (callerIssues) attachCallerValidationIssues(publicError, callerIssues);
      throw publicError;
    }
    throw new PublicOperationError("validation", ERR_INVALID_INPUT);
  }
}
export const bindInvoke =
  (check: () => void, sig: AbortSignal, run: Operations["invoke"]): Operations["invoke"] =>
  (n, i, s) => (check(), sig.throwIfAborted(), run(n, i, s ? AbortSignal.any([sig, s]) : sig));
