import type * as O from "@madarch/contract-operations";
import type { OperationReceipt } from "@madarch/contract-operation-receipt";
type SafeJson = OperationReceipt["safeArgs"];
type Outcome = OperationReceipt["outcome"];
type RA = O.RuleAuthority;
interface AccessLike {
  readonly workspaceId: string;
  readonly principal: O.Principal;
  readonly permissions: readonly string[];
  readonly clientRights?: ClientRights | undefined;
}
type HostLike<A extends AccessLike, C> = { current(): A; subscribe(listener: (change?: C) => void): () => void };
type ClientRights = Readonly<{ actions: readonly string[]; types: readonly string[] }>;
type ClientGrant = Parameters<NonNullable<O.Operations["forClient"]>>[0];
type Op = { scope: O.OperationScope; descriptor: O.OperationDescriptor };
type Access = AccessLike & { revision: string; opaque: unknown };
type PF = (id: string, ws: string, rev: string) => readonly string[] | undefined;
type CHost<A extends Access, C> = HostLike<A, C> & { permissionsFor?: PF };
const NF = "Operation not found",
  freeze = Object.freeze;
const SK = /password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer|grant/i;
const TOKEN_COUNT = /^(?:total|input|output|max|protected)Tokens$/i;
const SV =
  /(?:Bearer\s+\S{8,}|Basic\s+\S{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gi;
const KV =
  /(["']?(?:password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi;
const isSecretKey = (k: string): boolean => SK.test(k) && !TOKEN_COUNT.test(k);
function safeString(v: string, seen: WeakSet<object>): SafeJson {
  const t = v.trim();
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
    try {
      return JSON.stringify(toSafeJson(JSON.parse(t), seen));
    } catch {
      /* ignore */
    }
  }
  return v.replace(SV, "[REDACTED]").replace(KV, "$1[REDACTED]");
}
const safeObj = (v: object, seen: WeakSet<object>): SafeJson => {
  if (seen.has(v)) return "[Circular]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((i) => toSafeJson(i, seen));
  const out: Record<string, SafeJson> = {};
  for (const [k, i] of Object.entries(v as Record<string, unknown>))
    if (i !== undefined) out[k] = isSecretKey(k) ? "[REDACTED]" : toSafeJson(i, seen);
  return out;
};
const safeScalar = (v: unknown): SafeJson => {
  if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return v;
  return v === null || v === undefined ? null : "[Unsupported]";
};
function toSafeJson(v: unknown, seen = new WeakSet()): SafeJson {
  if (typeof v === "string") return safeString(v, seen);
  return v && typeof v === "object" ? safeObj(v, seen) : safeScalar(v);
}
const sha = async (v: unknown): Promise<string> => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(toSafeJson(v))));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
};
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
export function bindAuthority(a: RA): RA | undefined {
  const rp = (a as Partial<RA> | null)?.runPrincipal as O.RunPrincipal | null | undefined;
  if (!rp || typeof rp !== "object" || !okIds(a, rp) || !isLive(rp)) return;
  const [allowedOperations, writeOperations] = [strs(rp.allowedOperations), strs(rp.writeOperations)];
  if (!allowedOperations || !writeOperations) return;
  const { runId, workspaceId, automationId, principalId, expiresAt } = rp;
  const p = freeze({ runId, workspaceId, automationId, principalId, expiresAt, allowedOperations, writeOperations });
  return freeze({ ruleId: a.ruleId, workspaceId, principalId, runId, runPrincipal: p });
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
export async function buildReceipt(b: RA, op: string, args: unknown, res: unknown, outcome: Outcome) {
  const { runId, ruleId: automationId, principalId: actorId, workspaceId } = b;
  return freeze({
    id: `op-receipt:${runId}:${crypto.randomUUID()}`,
    workspaceId,
    runId,
    automationId,
    actorId,
    operation: op,
    mode: "write" as const,
    outcome,
    safeArgs: toSafeJson(args),
    resultDigest: await sha(res),
    occurredAt: new Date().toISOString(),
  });
}
const A = Object.fromEntries(
  "list=read get=read search=read schema=read show=read text=read relation.list=read create=create relation.link=create upsert=create,update update=update delete=delete relation.unlink=delete"
    .split(" ")
    .map((x) => x.split("=") as [string, string]),
);
const opActs = (op: string) => A[op]?.split(",");
const TYPES =
  /^(adr|diagram|rule|document|statement|requirement|use-case|milestone|open-question|component|glossary-term|person|task)$/;
const okActs = (acts: readonly string[] | undefined, r: ClientRights) =>
  acts !== undefined && acts.every((a) => r.actions.includes(a));
const okType = (t: string, acts: readonly string[] | undefined, r: ClientRights): boolean =>
  acts !== undefined &&
  (t === "graph" ? acts.every((a) => a === "read") : TYPES.test(t) && (r.types.includes("*") || r.types.includes(t)));
export const clientOperation = ({ scope, descriptor }: Op, r?: ClientRights): boolean => {
  const m = scope === "workspace" ? /^([a-z][a-z0-9-]*)\.(.+)$/.exec(descriptor.name) : null;
  const [t, op] = m?.slice(1) ?? [];
  if (!t || !op || !r || !r.actions.length || !r.types.length) return false;
  const acts = opActs(op);
  return okActs(acts, r) && okType(t, acts, r);
};
const grants = (g: ClientGrant | null | undefined) => {
  if (!g || typeof g !== "object" || typeof g.live !== "function" || !(g.live as () => boolean)()) throw new Error(NF);
  const [a, t] = [strs(g.actions, 1), strs(g.types, 1, true)];
  if (!a || !t || ![g.principalId, g.grantId, g.workspaceId, g.revision].every(ne)) throw new Error(NF);
  return { g, actions: a, types: t };
};
export function clientHost<A extends Access, C>(base: CHost<A, C>, grant: ClientGrant | null | undefined) {
  return {
    subscribe: (l: (change?: C) => void) => base.subscribe(l),
    current() {
      const { g, actions, types } = grants(grant);
      const a = base.current();
      if (a.workspaceId !== g.workspaceId || a.revision !== g.revision) throw new Error(NF);
      const p = base.permissionsFor?.(g.principalId as string, g.workspaceId as string, g.revision as string);
      const s = p ?? (a.principal.id === g.principalId ? a.permissions : []);
      const [rd, wr] = [actions.includes("read"), actions.some((x) => x !== "read")];
      const permissions = s.filter((p) => (rd && p.endsWith(".read")) || (wr && p.endsWith(".write")));
      const id = g.principalId as string;
      return { ...a, principal: { id, types }, opaque: undefined, permissions, clientRights: { actions, types } };
    },
  };
}
export { awaitWithSignal } from "./abort.ts";
