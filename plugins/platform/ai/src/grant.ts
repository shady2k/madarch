import { AiError, type AiOpenInput, type AiTool, type AiToolGateway, type RunPrincipal } from "@madarch/contract-ai";
import { isAccessValid, type AccessSnapshot, type AiHost } from "./access.ts";
type Rec = Readonly<Record<string, unknown>>;
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
export function validatePrincipal(i: AiOpenInput, snap: AccessSnapshot): RunPrincipal {
  const p = i.principal;
  if (!p) throw new AiError("forbidden", "RunPrincipal required");
  if (
    !nonEmpty(p.automationId) ||
    p.workspaceId !== snap.workspaceId ||
    p.principalId !== snap.principalId ||
    p.runId !== i.runId
  )
    throw new AiError("forbidden", "RunPrincipal mismatch");
  const expMs = Date.parse(p.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) throw new AiError("access_revoked", "RunPrincipal expired");
  return Object.freeze({
    ...p,
    allowedOperations: Object.freeze([...p.allowedOperations]),
    writeOperations: Object.freeze([...p.writeOperations]),
  });
}
export function createToolGateway(
  host: AiHost,
  snap: AccessSnapshot,
  pr: RunPrincipal,
  tools: readonly AiTool[],
  exec: AiOpenInput["executeTool"],
): AiToolGateway {
  const byName = new Map(tools.map((t) => [t.name, Object.freeze({ ...t })]));
  const [allowed, writes] = [new Set(pr.allowedOperations), new Set(pr.writeOperations)];
  const expMs = Date.parse(pr.expiresAt);
  let revoked = false;
  const alive = (sig: AbortSignal) =>
    !revoked && !sig.aborted && Number.isFinite(expMs) && Date.now() < expMs && isAccessValid(host, snap);
  const checkTool = (name: string) => {
    const tool = byName.get(name);
    if (!tool || !allowed.has(name)) throw new AiError("forbidden", "Tool not permitted");
    if ((tool.mode === "write" || writes.has(name)) && !writes.has(name))
      throw new AiError("forbidden", "Operation mode denied");
    if (!exec) throw new AiError("forbidden", "Tool executor unavailable");
    return exec;
  };
  const call: AiToolGateway["call"] = async (name, args, sig) => {
    if (!alive(sig)) throw new AiError("access_revoked", "Tool grant revoked");
    const output = await checkTool(name)({ runId: pr.runId, tool: name, args: args as Rec }, sig);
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
