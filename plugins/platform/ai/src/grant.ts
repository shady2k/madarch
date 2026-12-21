import { AiError, type AiOpenInput, type AiTool, type AiToolGateway, type RunPrincipal } from "@madarch/contract-ai";
import { isAccessValid, type AccessSnapshot, type AiHost } from "./access.ts";
import { redactValue } from "./observer.ts";
type Rec = Readonly<Record<string, unknown>>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const digest = async (v: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(redactValue(v) ?? null));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
};
const checkRequired = (p: Rec, args: Rec) => {
  for (const k of Array.isArray(p.required) ? p.required : [])
    if (typeof k === "string" && !Object.hasOwn(args, k)) throw new AiError("forbidden", `Missing arg: ${k}`);
};
const checkExtra = (p: Rec, args: Rec) => {
  const props = p.additionalProperties === false && isRec(p.properties) ? p.properties : undefined;
  if (props)
    for (const k of Object.keys(args))
      if (!Object.hasOwn(props, k)) throw new AiError("forbidden", `Unexpected arg: ${k}`);
};
function checkArgs(tool: AiTool, args: Rec): void {
  if (!isRec(args)) throw new AiError("forbidden", "Invalid tool arguments");
  const p = isRec(tool.parameters) ? tool.parameters : undefined;
  if (!p) return;
  checkRequired(p, args);
  checkExtra(p, args);
}
export function buildPrincipal(i: AiOpenInput, cid: string, snap: AccessSnapshot, ms: number): RunPrincipal {
  const p = i.principal;
  if (!p) {
    const r = Object.freeze(i.tools.filter((t) => t.mode !== "write").map((t) => t.name));
    return Object.freeze({
      workspaceId: snap.workspaceId,
      automationId: i.automationId ?? cid,
      runId: i.runId,
      principalId: snap.principalId,
      expiresAt: new Date(Date.now() + ms).toISOString(),
      allowedOperations: r,
      writeOperations: Object.freeze([]),
    });
  }
  if (p.workspaceId !== snap.workspaceId || p.principalId !== snap.principalId || p.runId !== i.runId)
    throw new AiError("forbidden", "RunPrincipal mismatch");
  const expMs = Date.parse(p.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) throw new AiError("access_revoked", "RunPrincipal expired");
  return Object.freeze({
    ...p,
    allowedOperations: Object.freeze([...p.allowedOperations]),
    writeOperations: Object.freeze([...p.writeOperations]),
  });
}
const authorize = (
  name: string,
  args: Rec,
  byName: ReadonlyMap<string, AiTool>,
  sets: readonly [ReadonlySet<string>, ReadonlySet<string>],
) => {
  const [allowed, writes] = sets;
  const tool = byName.get(name);
  if (!tool || !allowed.has(name)) throw new AiError("forbidden", "Tool not permitted");
  const isWrite = tool.mode === "write" || writes.has(name);
  if (isWrite && !writes.has(name)) throw new AiError("forbidden", "Operation mode denied");
  checkArgs(tool, args);
  return isWrite;
};
const invokeChecked = async (
  pr: RunPrincipal,
  name: string,
  args: Rec,
  sig: AbortSignal,
  alive: (s: AbortSignal) => boolean,
  isWrite: boolean,
  exec: AiOpenInput["executeTool"],
) => {
  if (!exec) throw new AiError("forbidden", "Tool executor unavailable");
  const output = await exec({ runId: pr.runId, tool: name, args }, sig);
  if (!alive(sig)) throw new AiError("access_revoked", "Tool grant revoked");
  if (!isWrite) return { output };
  const receipt = Object.freeze({
    runId: pr.runId,
    actorId: pr.principalId,
    tool: name,
    args: redactValue(args) as Rec,
    resultDigest: await digest(output),
    timestamp: new Date().toISOString(),
  });
  return { output, receipt };
};
export function createToolGateway(
  host: AiHost,
  snap: AccessSnapshot,
  pr: RunPrincipal,
  tools: readonly AiTool[],
  exec: AiOpenInput["executeTool"],
): AiToolGateway {
  const byName = new Map(tools.map((t) => [t.name, Object.freeze({ ...t })]));
  const sets: [Set<string>, Set<string>] = [new Set(pr.allowedOperations), new Set(pr.writeOperations)];
  const expMs = Date.parse(pr.expiresAt);
  let revoked = false;
  const alive = (sig: AbortSignal) =>
    !revoked && !sig.aborted && Number.isFinite(expMs) && Date.now() < expMs && isAccessValid(host, snap);
  const call: AiToolGateway["call"] = (name, args, sig) => {
    if (!alive(sig)) return Promise.reject(new AiError("access_revoked", "Tool grant revoked"));
    return invokeChecked(pr, name, args, sig, alive, authorize(name, args, byName, sets), exec);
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
