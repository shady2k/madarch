import { DEFAULT_RECEIPT_RESPONSE_MAX_BYTES, digestAuditValue, redactResponseValue } from "./redact.ts";
import type * as O from "@madarch/contract-operations";
import type { Actor, Via } from "@madarch/contract-audit";
import type { OperationReceipt, ReceiptResponse } from "@madarch/contract-operation-receipt";
type CR = Readonly<{ actions: readonly string[]; types: readonly string[] }>;
type ClientGrant = Readonly<{
  readonly live?: () => boolean;
  readonly actions?: readonly string[];
  readonly types?: readonly string[];
  readonly principalId?: string;
  readonly grantId?: string | undefined;
  readonly revision?: string;
  readonly workspaceId?: string | null;
  readonly via?: string | undefined;
  readonly name?: string;
  readonly issuedBy?: string;
}>;
type Op = { scope: O.OperationScope; descriptor: O.OperationDescriptor };
type RA = O.RuleAuthority;
const NF = "Operation not found",
  freeze = Object.freeze;
interface AccessLike {
  readonly workspaceId: string;
  readonly principal: O.Principal;
  readonly permissions: readonly string[];
  readonly clientRights?: CR | undefined;
  readonly actor?: Actor | undefined;
  readonly via?: Via | undefined;
  readonly issuedBy?: string | undefined;
}
type HostLike<A extends AccessLike, C> = { current(): A; subscribe(listener: (change?: C) => void): () => void };
type ScopeValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ScopeValue[]
  | { readonly [key: string]: ScopeValue };
const ne = (v: ScopeValue): v is string => typeof v === "string" && v.trim().length > 0;
const strs = (v: ScopeValue, n = 0, star = false): readonly string[] | undefined =>
  Array.isArray(v) && v.length >= n && v.every((s) => typeof s === "string" && s !== "" && (star || !s.includes("*")))
    ? freeze(v.slice())
    : undefined;
export const isLive = (rp: O.RunPrincipal): boolean =>
  Number.isFinite(Date.parse(rp.expiresAt)) && Date.parse(rp.expiresAt) > Date.now();
const okIds = (a: RA, rp: O.RunPrincipal): boolean =>
  [a.ruleId, a.workspaceId, a.principalId, a.runId, rp.automationId, rp.expiresAt].every(ne) &&
  (["runId", "workspaceId", "principalId"] as const).every((k) => rp[k] === a[k]) &&
  rp.automationId === a.ruleId;
const runProvenance = (a: RA) => a.audit && { audit: a.audit };
function bindRunPrincipal(a: RA) {
  const rp = (a as Partial<RA> | null)?.runPrincipal;
  if (!rp || typeof rp !== "object" || !okIds(a, rp) || !isLive(rp)) return;
  const { runId, workspaceId, automationId, principalId, expiresAt } = rp;
  const allowedOperations = strs(rp.allowedOperations);
  const writeOperations = strs(rp.writeOperations);
  return allowedOperations && writeOperations
    ? bindRunEntityTypes(
        { runId, workspaceId, automationId, principalId, expiresAt, allowedOperations, writeOperations },
        rp.entityTypes,
      )
    : undefined;
}
function bindRunEntityTypes(principal: O.RunPrincipal, types: ScopeValue) {
  if (types === undefined) return freeze(principal);
  const entityTypes = strs(types);
  return entityTypes && freeze({ ...principal, entityTypes });
}
export function bindAuthority(a: RA): RA | undefined {
  const p = bindRunPrincipal(a);
  if (!p) return;
  const { workspaceId, principalId, runId } = p;
  return freeze({ ruleId: a.ruleId, workspaceId, principalId, runId, runPrincipal: p, ...runProvenance(a) });
}
export const canOp = (rp: O.RunPrincipal, n: string, m: "read" | "write") =>
  rp.allowedOperations.includes(n) && (m !== "write" || rp.writeOperations.includes(n));
export function scopedHost<A extends AccessLike, C>(h: HostLike<A, C>, au: RA, ps: readonly string[], err: string) {
  const ceil = new Set(ps);
  return {
    subscribe: (l: (change?: C) => void) => h.subscribe(l),
    current() {
      const a = isLive(au.runPrincipal) ? h.current() : undefined;
      if (!a || a.workspaceId !== au.workspaceId || a.principal.id !== au.principalId) throw new Error(err);
      return { ...a, permissions: a.permissions.filter((p) => ceil.has(p)) };
    },
  };
}
const hasResponseBody = (kind: ReceiptResponse["kind"]) => kind === "object" || kind === "array" || kind === "value";
export async function buildReceipt(
  r: Omit<OperationReceipt, "resultDigest" | "occurredAt">,
  result: unknown,
  maxResponseBytes = DEFAULT_RECEIPT_RESPONSE_MAX_BYTES,
) {
  const response = r.response
    ? freeze(
        hasResponseBody(r.response.kind) && !Object.hasOwn(r.response, "body")
          ? { ...r.response, ...redactResponseValue(result, r.operation, maxResponseBytes) }
          : { ...r.response },
      )
    : undefined;
  return freeze({
    ...r,
    ...(response && { response }),
    resultDigest: await digestAuditValue(result),
    occurredAt: new Date().toISOString(),
  });
}
export {
  DEFAULT_RECEIPT_RESPONSE_MAX_BYTES,
  redactResponseValue,
  safeErrorCode,
  sanitizeErrorMessage,
} from "./redact.ts";
export { safeArgsFrom } from "./safe-args.ts";
const A = Object.fromEntries(
  "list=read get=read search=read schema=read show=read text=read relation.list=read create=create relation.link=create upsert=create,update update=update delete=delete relation.unlink=delete"
    .split(" ")
    .map((x) => x.split("=") as [string, string]),
);
const opActs = (prefix: string, op: string) => {
  if (prefix === "graph" && ["neighbors", "batch_get", "types", "impact"].includes(op)) return ["read"];
  return A[op]?.split(",");
};

const okOp = (acts: readonly string[] | undefined, t: string, descriptor: O.OperationDescriptor, r: CR): boolean => {
  // The batch operation delegates every write to this same scoped operation facade.
  if (descriptor.name === "graph.write") return r.actions.some((action) => action !== "read");
  const kind = descriptor.registeredEntityKind;
  return (
    acts !== undefined &&
    acts.every((a) => r.actions.includes(a)) &&
    (t === "graph"
      ? acts.every((a) => a === "read")
      : kind !== undefined && kind.length > 0 && (r.types.includes("*") || r.types.includes(kind)))
  );
};
export const clientOperation = ({ scope, descriptor }: Op, r?: CR): boolean => {
  const m = scope === "workspace" ? /^([a-z][a-z0-9-]*)\.(.+)$/.exec(descriptor.name) : null;
  if (!m) return false;
  const [, t, op] = m;
  if (!t || !op || !r || !r.actions.length || !r.types.length) return false;
  return okOp(opActs(t, op), t, descriptor, r);
};
const grants = (g: ClientGrant | null | undefined) => {
  if (!g || typeof g.live !== "function" || !(g.live as () => boolean)()) throw new Error(NF);
  const [a, t] = [strs(g.actions, 1), strs(g.types, 1, true)];
  if (!a || !t || ![g.principalId, g.grantId, g.revision].every(ne) || typeof g.workspaceId !== "string")
    throw new Error(NF);
  return { g, actions: a, types: t };
};
export function clientHost<A extends AccessLike & { revision: string }, C>(
  base: HostLike<A, C> & { permissionsFor?: (id: string, ws: string, rev: string) => readonly string[] | undefined },
  grant: ClientGrant | null | undefined,
  browser = false,
): HostLike<A, C> {
  return {
    subscribe: (l) => base.subscribe(l),
    current() {
      const { g, actions, types } = grants(grant);
      const a = base.current();
      if (a.workspaceId !== g.workspaceId || a.revision !== g.revision) throw new Error(NF);
      const p = base.permissionsFor?.(g.principalId as string, g.workspaceId, g.revision);
      const s = p ?? (a.principal.id === g.principalId ? a.permissions : []);
      if (browser) {
        const id = g.principalId as string;
        return {
          ...a,
          principal: { id },
          permissions: s,
          actor: { kind: "user" as const, id, name: id === "local" ? "Local owner" : id },
          via: "web" as const,
        };
      }
      return clientAccess(a, g, { actions, types }, s);
    },
  };
}
export { awaitWithSignal } from "./abort.ts";

function clientAccess<A extends AccessLike>(a: A, g: ClientGrant, rights: CR, s: readonly string[]) {
  const { actions, types } = rights;
  const [rd, wr] = [actions.includes("read"), actions.some((x) => x !== "read")];
  const permissions = s.filter((p) => (rd && p.endsWith(".read")) || (wr && p.endsWith(".write")));
  const id = g.principalId as string;
  const via = g.via === "mcp" ? "mcp" : "cli";
  if (!a.workspaceId) throw new Error(NF);
  const name = typeof g.name === "string" && g.name.trim() ? g.name.trim() : undefined;
  const actor = {
    kind: "agent",
    id: g.grantId as string,
    name: name ?? (via === "mcp" ? "MCP client" : "CLI client"),
  } as const;
  return {
    ...a,
    // Host-specific data belongs to the original principal.
    opaque: undefined,
    principal: { id, types },
    permissions,
    clientRights: { actions, types },
    issuedBy: typeof g.issuedBy === "string" ? g.issuedBy : undefined,
    actor,
    via,
  };
}
