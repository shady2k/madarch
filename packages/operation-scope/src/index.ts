import type * as O from "@madarch/contract-operations";
import type { OperationReceipt } from "@madarch/contract-operation-receipt";
type SafeJson = OperationReceipt["safeArgs"];
interface AccessLike {
  readonly workspaceId: string;
  readonly principal: O.Principal;
  readonly permissions: readonly string[];
  readonly clientRights?: ClientRights | undefined;
}
type HostLike<A extends AccessLike, C> = { current(): A; subscribe(listener: (change?: C) => void): () => void };
type ClientGrant = Readonly<{ principalId: string; grantId: string; workspaceId: string | null }> &
  Readonly<{ revision: string; actions: readonly string[]; types: readonly string[]; live: () => boolean }>;
type ClientRights = Readonly<{ actions: readonly string[]; types: readonly string[] }>;
const SK = /password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer|grant/i;
const TOKEN_COUNT = /^(?:total|input|output|max|protected)Tokens$/i;
const SV =
  /(?:Bearer\s+\S{8,}|Basic\s+\S{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gi;
const KV =
  /(["']?(?:password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi;
const isSecretKey = (k: string): boolean => SK.test(k) && !TOKEN_COUNT.test(k);
const redact = (v: string): string => v.replace(SV, "[REDACTED]").replace(KV, "$1[REDACTED]");
function safeString(v: string, seen: WeakSet<object>): SafeJson {
  const t = v.trim();
  if (!(t.startsWith("{") && t.endsWith("}")) && !(t.startsWith("[") && t.endsWith("]"))) return redact(v);
  try {
    return JSON.stringify(toSafeJson(JSON.parse(t), seen));
  } catch {
    return redact(v);
  }
}
const safeObj = (v: object, seen: WeakSet<object>): SafeJson => {
  if (seen.has(v)) return "[Circular]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((i) => toSafeJson(i, seen));
  const entries = Object.entries(v as Record<string, unknown>).filter(([, i]) => i !== undefined);
  return Object.fromEntries(entries.map(([k, i]) => [k, isSecretKey(k) ? "[REDACTED]" : toSafeJson(i, seen)]));
};
const safeNum = (v: number): SafeJson => (Number.isFinite(v) ? v : null);
const safeScalar = (v: unknown): SafeJson => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return safeNum(v);
  return v === null || v === undefined ? null : "[Unsupported]";
};
const toSafeJson = (v: unknown, seen = new WeakSet()): SafeJson =>
  typeof v === "string" ? safeString(v, seen) : v && typeof v === "object" ? safeObj(v, seen) : safeScalar(v);
const sha = async (v: unknown): Promise<string> => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(toSafeJson(v))));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
};
const ne = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isStr = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;
const strList = (v: unknown, ok?: (s: string) => boolean): readonly string[] | undefined =>
  Array.isArray(v) && v.length > 0 && v.every((s) => isStr(s) && (!ok || ok(s))) ? Object.freeze(v.slice()) : undefined;
const strs = (v: unknown): readonly string[] | undefined => strList(v, (s) => !s.includes("*"));
export const isLive = (rp: O.RunPrincipal): boolean =>
  Number.isFinite(Date.parse(rp.expiresAt)) && Date.parse(rp.expiresAt) > Date.now();
const okIds = (a: O.RuleAuthority, rp: O.RunPrincipal): boolean =>
  [a.ruleId, a.workspaceId, a.principalId, a.runId, rp.automationId, rp.expiresAt].every(ne) &&
  (["runId", "workspaceId", "principalId"] as const).every((k) => rp[k] === a[k]) &&
  rp.automationId === a.ruleId;
export function bindAuthority(a: O.RuleAuthority): O.RuleAuthority | undefined {
  const rp = (a as Partial<O.RuleAuthority> | null)?.runPrincipal as O.RunPrincipal | null | undefined;
  if (!rp || typeof rp !== "object" || !okIds(a, rp) || !isLive(rp)) return;
  const [allowedOperations, writeOperations] = [strs(rp.allowedOperations), strs(rp.writeOperations)];
  if (!allowedOperations || !writeOperations) return;
  return Object.freeze({ ...a, runPrincipal: Object.freeze({ ...rp, allowedOperations, writeOperations }) });
}
export const canOp = (rp: O.RunPrincipal, n: string, m: "read" | "write") =>
  rp.allowedOperations.includes(n) && (m !== "write" || rp.writeOperations.includes(n));
export function scopedHost<A extends AccessLike, C>(
  host: HostLike<A, C>,
  auth: O.RuleAuthority,
  perms: readonly string[],
  errNotFound: string,
): HostLike<A, C> {
  const ceil = new Set(perms);
  return {
    subscribe: (l) => host.subscribe(l),
    current() {
      const a = isLive(auth.runPrincipal) ? host.current() : undefined;
      if (!a || a.workspaceId !== auth.workspaceId || a.principal.id !== auth.principalId) throw new Error(errNotFound);
      return { ...a, permissions: a.permissions.filter((p) => ceil.has(p)) };
    },
  };
}
type Outcome = OperationReceipt["outcome"];
export async function buildReceipt(b: O.RuleAuthority, op: string, args: unknown, res: unknown, outcome: Outcome) {
  const base = {
    id: `op-receipt:${b.runId}:${crypto.randomUUID()}`,
    workspaceId: b.workspaceId,
    runId: b.runId,
    automationId: b.ruleId,
    actorId: b.principalId,
    operation: op,
    mode: "write" as const,
    outcome,
    safeArgs: toSafeJson(args),
    occurredAt: new Date().toISOString(),
  };
  return Object.freeze({ ...base, resultDigest: await sha(res) });
}
const CLIENT_TYPES =
  /^(adr|diagram|rule|document|statement|requirement|use-case|milestone|open-question|component|glossary-term|person|task|graph)$/;
const ACTIONS = new Set(["read", "create", "update", "delete"]);
function clientAction(op: string): readonly string[] | undefined {
  if (["list", "get", "search", "schema", "show", "text", "relation.list"].includes(op)) return ["read"];
  if (["create", "relation.link"].includes(op)) return ["create"];
  if (op === "upsert") return ["create", "update"];
  if (op === "update") return ["update"];
  return ["delete", "relation.unlink"].includes(op) ? ["delete"] : undefined;
}
function clientTarget(name: string) {
  const m = /^([a-z][a-z0-9-]*)\.(.+)$/.exec(name);
  const [type, actions] = [m?.[1], clientAction(m?.[2] ?? "")];
  return actions && (type === undefined || CLIENT_TYPES.test(type)) ? { type, actions } : undefined;
}
const okT = (t: string | undefined, a: readonly string[]) => !t || t === "graph" || a.includes("*") || a.includes(t);
export const clientOperation = (
  { scope, descriptor }: { scope: O.OperationScope; descriptor: O.OperationDescriptor },
  rights?: ClientRights,
): boolean => {
  const target = scope === "workspace" ? clientTarget(descriptor.name) : undefined;
  if (!target || !rights || !rights.actions.length || !rights.types.length) return false;
  return target.actions.every((a) => rights.actions.includes(a)) && okT(target.type, rights.types);
};
function grantRights(g: ClientGrant | null | undefined) {
  if (!g || typeof g !== "object") throw new Error("Operation not found");
  const [actions, types] = [strList(g.actions, (s) => ACTIONS.has(s)), strList(g.types)];
  const live = typeof g.live === "function" && g.live();
  if (!live || !actions || !types) throw new Error("Operation not found");
  if (![g.principalId, g.grantId, g.workspaceId, g.revision].every(ne)) throw new Error("Operation not found");
  return { g, actions, types };
}
export function clientHost<A extends AccessLike & { revision: string; opaque: unknown }, C>(
  base: HostLike<A, C>,
  grant: ClientGrant | null | undefined,
): HostLike<A, C> {
  return {
    subscribe: (listener) => base.subscribe(listener),
    current() {
      const { g, actions, types } = grantRights(grant);
      const a = base.current();
      if (a.workspaceId !== g.workspaceId || a.revision !== g.revision) throw new Error("Operation not found");
      const [read, write] = [actions.includes("read"), actions.some((x) => x !== "read")];
      const permissions = a.permissions.filter((p) => (read && p.endsWith(".read")) || (write && p.endsWith(".write")));
      const access = { ...a, principal: { id: g.principalId }, opaque: undefined, permissions };
      return { ...access, clientRights: { actions, types } };
    },
  };
}
export { awaitWithSignal } from "./abort.ts";
