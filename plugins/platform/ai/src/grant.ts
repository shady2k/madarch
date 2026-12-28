import { AiError, type AiOpenInput, type AiTool, type AiToolGateway, type RunPrincipal } from "@madarch/contract-ai";
import { isAccessValid, type AccessSnapshot, type AiHost } from "./access.ts";
type Rec = Readonly<Record<string, unknown>>;
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
function principalMismatch(p: RunPrincipal, i: AiOpenInput, snap: AccessSnapshot): string[] {
  const checks: readonly [string, boolean][] = [
    ["automationId", !nonEmpty(p.automationId)],
    ["workspaceId", p.workspaceId !== snap.workspaceId],
    ["principalId", p.principalId !== snap.principalId],
    ["runId", p.runId !== i.runId],
  ];
  return checks.filter(([, failed]) => failed).map(([field]) => field);
}
export function validatePrincipal(i: AiOpenInput, snap: AccessSnapshot): RunPrincipal {
  const p = i.principal;
  if (!p) throw new AiError("forbidden", "RunPrincipal required");
  const mismatch = principalMismatch(p, i, snap);
  if (mismatch.length) throw new AiError("forbidden", `RunPrincipal mismatch (${mismatch.join(", ")})`);
  const expMs = Date.parse(p.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) throw new AiError("access_revoked", "RunPrincipal expired");
  return Object.freeze({
    ...p,
    allowedOperations: Object.freeze([...p.allowedOperations]),
    writeOperations: Object.freeze([...p.writeOperations]),
  });
}
const deny = (msg: string, onDenied?: (reason: string) => void): never => {
  onDenied?.(msg);
  throw new AiError("forbidden", msg);
};
const catchForbidden = (err: unknown, onDenied?: (reason: string) => void): never => {
  if (err instanceof AiError && err.code === "forbidden" && err.message.trim()) onDenied?.(err.message);
  throw err;
};
const checkToolAccess = (
  byName: ReadonlyMap<string, AiTool>,
  allowed: ReadonlySet<string>,
  writes: ReadonlySet<string>,
  exec: AiOpenInput["executeTool"],
  name: string,
  onDenied?: (reason: string) => void,
) => {
  const tool = byName.get(name);
  if (!tool) return deny("Tool not registered in grant (unknown)", onDenied);
  if (!allowed.has(name)) return deny(`Tool not permitted (${name})`, onDenied);
  if ((tool.mode === "write" || writes.has(name)) && !writes.has(name))
    return deny(`Operation mode denied (${name}: mode=${tool.mode ?? "unknown"})`, onDenied);
  if (!exec) return deny(`Tool executor unavailable (${name})`, onDenied);
  return exec;
};
export function createToolGateway(
  host: AiHost,
  snap: AccessSnapshot,
  pr: RunPrincipal,
  tools: readonly AiTool[],
  exec: AiOpenInput["executeTool"],
  onDenied?: (reason: string) => void,
): AiToolGateway {
  const byName = new Map(tools.map((t) => [t.name, Object.freeze({ ...t })]));
  const [allowed, writes] = [new Set(pr.allowedOperations), new Set(pr.writeOperations)];
  const expMs = Date.parse(pr.expiresAt);
  let revoked = false;
  const alive = (sig: AbortSignal) =>
    !revoked && !sig.aborted && Number.isFinite(expMs) && Date.now() < expMs && isAccessValid(host, snap);
  const call: AiToolGateway["call"] = async (name, args, sig) => {
    if (!alive(sig)) throw new AiError("access_revoked", "Tool grant revoked");
    const run = checkToolAccess(byName, allowed, writes, exec, name, onDenied);
    const output = await run({ runId: pr.runId, tool: name, args: args as Rec }, sig).catch((e: unknown) =>
      catchForbidden(e, onDenied),
    );
    if (!alive(sig)) throw new AiError("access_revoked", "Tool grant revoked");
    return { output };
  };
  return {
    runId: pr.runId,
    tools: Object.freeze([...byName.values()]),
    revoke: () => {
      revoked = true;
    },
    isRevoked: () => revoked,
    toJSON: () => "[AiMcpGrant]",
    call,
  };
}
