import type * as O from "@madarch/contract-operations";
import type { OperationReceipt } from "@madarch/contract-operation-receipt";
type SafeJson = OperationReceipt["safeArgs"];
interface AccessLike {
  readonly workspaceId: string;
  readonly principal: O.Principal;
  readonly permissions: readonly string[];
}
type HostLike<A extends AccessLike, C> = { current(): A; subscribe(listener: (change?: C) => void): () => void };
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
      // fall through to regex redaction
    }
  }
  return v.replace(SV, "[REDACTED]").replace(KV, "$1[REDACTED]");
}
const safeObj = (v: object, seen: WeakSet<object>): SafeJson => {
  if (seen.has(v)) return "[Circular]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((i) => toSafeJson(i, seen));
  const out: Record<string, SafeJson> = {};
  for (const [k, i] of Object.entries(v as Record<string, unknown>)) {
    if (i !== undefined) out[k] = isSecretKey(k) ? "[REDACTED]" : toSafeJson(i, seen);
  }
  return out;
};
const safeNum = (v: number): SafeJson => (Number.isFinite(v) ? v : null);
const safeScalar = (v: unknown): SafeJson => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return safeNum(v);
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
const strs = (v: unknown): readonly string[] | undefined =>
  Array.isArray(v) && v.every((s) => typeof s === "string" && s.length > 0 && !s.includes("*"))
    ? Object.freeze(v.slice())
    : undefined;
export const isLive = (rp: O.RunPrincipal): boolean =>
  Number.isFinite(Date.parse(rp.expiresAt)) && Date.parse(rp.expiresAt) > Date.now();
const okIds = (a: O.RuleAuthority, rp: O.RunPrincipal): boolean =>
  [a.ruleId, a.workspaceId, a.principalId, a.runId, rp.automationId, rp.expiresAt].every(ne) &&
  [
    rp.runId === a.runId,
    rp.workspaceId === a.workspaceId,
    rp.principalId === a.principalId,
    rp.automationId === a.ruleId,
  ].every(Boolean);
export function bindAuthority(a: O.RuleAuthority): O.RuleAuthority | undefined {
  const rp = (a as Partial<O.RuleAuthority> | null)?.runPrincipal as O.RunPrincipal | null | undefined;
  if (!rp || typeof rp !== "object" || !okIds(a, rp) || !isLive(rp)) return;
  const [allowedOperations, writeOperations] = [strs(rp.allowedOperations), strs(rp.writeOperations)];
  if (!allowedOperations || !writeOperations) return;
  const { runId, workspaceId, automationId, principalId, expiresAt } = rp;
  const p = Object.freeze({
    runId,
    workspaceId,
    automationId,
    principalId,
    expiresAt,
    allowedOperations,
    writeOperations,
  });
  return Object.freeze({ ruleId: a.ruleId, workspaceId, principalId, runId, runPrincipal: p });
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
export async function buildReceipt(
  b: O.RuleAuthority,
  op: string,
  args: unknown,
  res: unknown,
  outcome: OperationReceipt["outcome"],
): Promise<OperationReceipt> {
  const { runId, ruleId: automationId, principalId: actorId, workspaceId } = b;
  const occurredAt = new Date().toISOString();
  return Object.freeze({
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
    occurredAt,
  });
}
export const clientOperation = ({
  scope,
  descriptor,
}: {
  scope: O.OperationScope;
  descriptor: O.OperationDescriptor;
}) =>
  scope === "workspace" &&
  (/^graph\.(schema|search|show|text)$/.test(descriptor.name) ||
    /^(adr|diagram|rule|document|statement|requirement|use-case|milestone|open-question|component|glossary-term|person|task)\.(list|get|search|schema|create|upsert|update|delete|relation\.(link|unlink|list))$/.test(
      descriptor.name,
    ));
export function clientHost<A extends AccessLike & { revision: string; opaque: unknown }, C>(
  base: HostLike<A, C>,
  grant: { principalId: string; workspaceId: string; revision: string; live: () => boolean },
): HostLike<A, C> {
  return {
    subscribe: (listener) => base.subscribe(listener),
    current() {
      const a = base.current();
      if (!grant.live() || a.workspaceId !== grant.workspaceId || a.revision !== grant.revision)
        throw new Error("Operation not found");
      return { ...a, principal: { id: grant.principalId }, opaque: undefined };
    },
  };
}
export { awaitWithSignal } from "./abort.ts";
