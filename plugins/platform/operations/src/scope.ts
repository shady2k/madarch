import type * as O from "@madarch/contract-operations";
import * as A from "./access.ts";
export type ReceiptEntry = {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly actor: string;
  readonly summary: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly occurredAt: string;
};
export type ReceiptSink = (entry: ReceiptEntry, signal: AbortSignal) => Promise<void> | void;
const SK = /password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer|grant/i;
const SV =
  /(?:Bearer\s+\S{8,}|Basic\s+\S{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gi;
function safe(v: unknown, seen = new WeakSet()): unknown {
  if (typeof v === "string") return v.replace(SV, "[REDACTED]");
  if (!v || typeof v !== "object") return v;
  if (seen.has(v)) return "[Circular]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((i) => safe(i, seen));
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, i]) => [k, SK.test(k) ? "[REDACTED]" : safe(i, seen)]),
  );
}
const sha = async (v: unknown) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(safe(v) ?? null)));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
};
const ne = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const strs = (v: unknown): readonly string[] | undefined =>
  Array.isArray(v) && v.every((s) => typeof s === "string" && s.length > 0 && !s.includes("*"))
    ? Object.freeze(v.slice())
    : undefined;
export const isLive = (rp: O.RunPrincipal) =>
  Number.isFinite(Date.parse(rp.expiresAt)) && Date.parse(rp.expiresAt) > Date.now();
const okIds = (a: O.RuleAuthority, rp: O.RunPrincipal) =>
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
export function scopedHost(host: A.Host, auth: O.RuleAuthority, perms: readonly string[]): A.Host {
  const ceil = new Set(perms);
  return {
    subscribe: (l) => host.subscribe(l),
    current() {
      const a = isLive(auth.runPrincipal) ? host.current() : undefined;
      if (!a || a.workspaceId !== auth.workspaceId || a.principal.id !== auth.principalId)
        throw new Error(A.ERR_NOT_FOUND);
      return { ...a, permissions: a.permissions.filter((p) => ceil.has(p)) };
    },
  };
}
const makeReceiptEntry = (b: O.RuleAuthority, op: string, args: unknown, resultDigest: string, outcome: string) => {
  const { runId, ruleId: automationId, principalId: actor, workspaceId } = b;
  const at = new Date().toISOString();
  const payload = {
    runId,
    automationId,
    actorId: actor,
    operation: op,
    mode: "write",
    args: safe(args),
    resultDigest,
    outcome,
    timestamp: at,
  };
  return {
    id: `op-receipt:${runId}:${crypto.randomUUID()}`,
    workspaceId,
    topic: "operation.receipt",
    entityType: "automation.run",
    entityId: runId,
    actor,
    summary: `${op} (${outcome})`,
    payload,
    occurredAt: at,
  };
};
export async function emitReceipt(
  sink: ReceiptSink,
  b: O.RuleAuthority,
  op: string,
  args: unknown,
  res: unknown,
  outcome: string,
) {
  const entry = makeReceiptEntry(b, op, args, await sha(res), outcome);
  // Non-transactional sink call: audit failure after settlement must not masquerade as rollback or trigger retry.
  await Promise.resolve()
    .then(() => sink(entry, AbortSignal.timeout(2_000)))
    .catch(() => undefined);
}
type Avail = ((ws: string) => (o: string) => boolean) | undefined;
const descFor = (
  host: A.Host,
  avail: Avail,
  e: A.GenerationState["table"] extends Map<string, infer V> ? V : never,
  en: Map<string, (o: string) => boolean>,
) => {
  try {
    const ws = A.readAuthorized(host, e.permission, e.scope).workspaceId;
    const ok = en.get(ws) ?? avail?.(ws) ?? (() => true);
    en.set(ws, ok);
    return ok(e.descriptor.owner) ? [e.descriptor] : [];
  } catch {
    return [];
  }
};
export function discover(
  host: A.Host,
  avail: Avail,
  state: A.GenerationState,
  names: Iterable<string>,
  scoped = false,
) {
  A.assertActive(state);
  const en = new Map<string, (o: string) => boolean>();
  return [...names].flatMap((n) => {
    const e = state.table.get(n);
    return !e || (scoped && (e.scope !== "workspace" || e.mode !== "read")) ? [] : descFor(host, avail, e, en);
  });
}
