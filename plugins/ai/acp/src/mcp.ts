import type * as A from "@madarch/contract-ai";
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpAdmissionRequest, McpOverAcpProvider, McpServerRegistration } from "@agentclientprotocol/sdk/unstable";
import { fromJsonSchema, McpServer, type JsonSchemaType } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const schemaOf = (t: A.AiTool) => {
  try {
    return isRec(t.parameters) ? fromJsonSchema(t.parameters as JsonSchemaType) : z.record(z.string(), z.unknown());
  } catch {
    return z.record(z.string(), z.unknown());
  }
};
const safeMsg = (e: unknown) =>
  e instanceof Error && (e.name === "AiError" || e.message.startsWith("Tool ")) ? e.message : "Tool call denied";
const checkSid = (r: McpAdmissionRequest, active: string | undefined, need: boolean) => {
  if (active && (need ? r.requireSession() : r.sessionId) && (need ? r.requireSession() : r.sessionId) !== active)
    r.rejectSession("Session mismatch");
};
const admitReq = (r: McpAdmissionRequest, allow: ReadonlySet<string>, active: string | undefined, ok: boolean) => {
  if (!ok) r.rejectSession("Tool grant revoked");
  checkSid(r, active, r.toolName !== undefined);
  if (r.toolName && !allow.has(r.toolName)) r.rejectSession("Tool not permitted");
};
const errOut = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
const runTool = async (
  t: A.AiTool,
  args: unknown,
  g: A.AiToolGateway | undefined,
  s: AbortSignal,
  onR: (r: A.AiAuditReceipt) => void,
) => {
  if (!g || g.isRevoked() || s.aborted) return errOut("Tool grant revoked");
  try {
    const res = await g.call(t.name, isRec(args) ? args : {}, s);
    if (res.receipt) onR(res.receipt);
    return { content: [{ type: "text" as const, text: JSON.stringify(res.output ?? null) }] };
  } catch (e) {
    return errOut(safeMsg(e));
  }
};
export function createScopedMcp(
  provider: McpOverAcpProvider,
  agentCtx: Parameters<McpOverAcpProvider["registerServer"]>[0],
  tools: readonly A.AiTool[],
  grant: A.AiToolGateway | undefined,
  getSid: () => string | undefined,
  onR: (r: A.AiAuditReceipt) => void,
): { registration: McpServerRegistration; close: () => Promise<void> } {
  const [allow, ac] = [new Set(tools.map((t) => t.name)), new AbortController()];
  const adapter = fromMcpServer(() => {
    const srv = new McpServer({ name: "madarch-operations", version: "1.0.0" });
    for (const t of tools)
      srv.registerTool(t.name, { description: t.description, inputSchema: schemaOf(t) }, (a) =>
        runTool(t, a, grant, ac.signal, onR),
      );
    return srv;
  });
  const ok = () => Boolean(grant && !grant.isRevoked() && !ac.signal.aborted);
  const registration = provider.registerServer(agentCtx, {
    name: "madarch-operations",
    handler: adapter.handler,
    admit: (r) => {
      admitReq(r, allow, getSid(), ok());
    },
  });
  return {
    registration,
    close: async () => {
      ac.abort();
      await registration.dispose();
      await adapter.close();
    },
  };
}
