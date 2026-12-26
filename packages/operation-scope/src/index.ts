import { digestAuditValue } from "./redact.ts";
import type * as O from "@madarch/contract-operations";
import type { Actor, Via } from "@madarch/contract-audit";
import type { OperationReceipt } from "@madarch/contract-operation-receipt";
type CR = Readonly<{ actions: readonly string[]; types: readonly string[] }>;
type ClientGrant = Readonly<Record<string, unknown>>;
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
const ne = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const strs = (v: unknown, n = 0, star = false): readonly string[] | undefined =>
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
export function bindAuthority(a: RA): RA | undefined {
  const rp = (a as Partial<RA> | null)?.runPrincipal as O.RunPrincipal | null | undefined;
  if (!rp || typeof rp !== "object" || !okIds(a, rp) || !isLive(rp)) return;
  const [allowedOperations, writeOperations] = [strs(rp.allowedOperations), strs(rp.writeOperations)];
  if (!allowedOperations || !writeOperations) return;
  const { runId, workspaceId, automationId, principalId, expiresAt } = rp;
  const p = freeze({ runId, workspaceId, automationId, principalId, expiresAt, allowedOperations, writeOperations });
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
export async function buildReceipt(r: Omit<OperationReceipt, "resultDigest" | "occurredAt">, result: unknown) {
  return freeze({ ...r, resultDigest: await digestAuditValue(result), occurredAt: new Date().toISOString() });
}
export { safeArgsFrom } from "./safe-args.ts";
const A = Object.fromEntries(
  "list=read get=read search=read schema=read show=read text=read relation.list=read create=create relation.link=create upsert=create,update update=update delete=delete relation.unlink=delete"
    .split(" ")
    .map((x) => x.split("=") as [string, string]),
);
const opActs = (op: string) => A[op]?.split(",");
const OPERATION_PREFIX = /^([a-z][a-z0-9-]*)\./;
const trimmed = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};
// Operation scope imports contracts type-only; keep this rule aligned with registeredEntityKind in @madarch/contract-ui.
function entityKindOf(descriptor: O.OperationDescriptor): string | undefined {
  const kind = trimmed(descriptor.entityKind);
  const prefix = OPERATION_PREFIX.exec(descriptor.name)?.[1];
  if (!kind || !prefix) return undefined;
  const local = kind.slice(kind.lastIndexOf(".") + 1);
  return [kind, local, trimmed(descriptor.entityType)].includes(prefix) ? kind : undefined;
}
const okOp = (acts: readonly string[] | undefined, t: string, descriptor: O.OperationDescriptor, r: CR): boolean => {
  const kind = entityKindOf(descriptor);
  return (
    acts !== undefined &&
    acts.every((a) => r.actions.includes(a)) &&
    (t === "graph"
      ? acts.every((a) => a === "read")
      : kind !== undefined && (r.types.includes("*") || r.types.includes(kind)))
  );
};
export const clientOperation = ({ scope, descriptor }: Op, r?: CR): boolean => {
  const m = scope === "workspace" ? /^([a-z][a-z0-9-]*)\.(.+)$/.exec(descriptor.name) : null;
  if (!m) return false;
  const [, t, op] = m;
  if (!t || !op || !r || !r.actions.length || !r.types.length) return false;
  return okOp(opActs(op), t, descriptor, r);
};
const grants = (g: ClientGrant | null | undefined) => {
  if (!g || typeof g.live !== "function" || !(g.live as () => boolean)()) throw new Error(NF);
  const [a, t] = [strs(g.actions, 1), strs(g.types, 1, true)];
  if (!a || !t || ![g.principalId, g.grantId, g.revision].every(ne) || typeof g.workspaceId !== "string")
    throw new Error(NF);
  return { g, actions: a, types: t };
};
export function clientHost<A extends AccessLike & { revision: string; opaque: unknown }, C>(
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
        return { ...a, principal: { id: g.principalId as string }, permissions: s, via: "web" as const };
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
    principal: { id, types },
    opaque: undefined,
    permissions,
    clientRights: { actions, types },
    issuedBy: typeof g.issuedBy === "string" ? g.issuedBy : undefined,
    actor,
    via,
  };
}
