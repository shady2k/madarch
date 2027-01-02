import { z } from "zod";
import type * as A from "@madarch/contract-ai";
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpAdmissionRequest, McpOverAcpProvider, McpServerRegistration } from "@agentclientprotocol/sdk/unstable";
import { fromJsonSchema, McpServer, type JsonSchemaType } from "@modelcontextprotocol/server";
import { MAX_JSON_DEPTH, jsonDictionary, jsonValueDefinitions, jsonValueRef } from "@madarch/plugin-api";

const payloadDepth = MAX_JSON_DEPTH - 1;
const fallbackSchema = fromJsonSchema({
  ...jsonDictionary(jsonValueRef(payloadDepth)),
  definitions: jsonValueDefinitions(payloadDepth),
});
const schemaOf = (t: A.AiTool) => {
  if (t.parameters && !Array.isArray(t.parameters)) {
    try {
      return fromJsonSchema(t.parameters as JsonSchemaType);
    } catch {
      // External tools without a usable schema still accept JSON arguments.
    }
  }
  return fallbackSchema;
};
const checkSid = (r: McpAdmissionRequest, active: string | undefined, need: boolean) => {
  const sid = need ? r.requireSession() : r.sessionId;
  if (active && sid && sid !== active) r.rejectSession("Session mismatch");
};
const admitReq = (r: McpAdmissionRequest, allow: ReadonlySet<string>, active: string | undefined, ok: boolean) => {
  if (!ok) r.rejectSession("Tool grant revoked");
  checkSid(r, active, r.toolName !== undefined);
  if (r.toolName && !allow.has(r.toolName)) r.rejectSession("Tool not permitted");
};
const errOut = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
const toolArguments = z.record(z.string(), z.json()).catch({});
const safeMsg = (error: Error | undefined) =>
  error && (error.name === "AiError" || error.message.startsWith("Tool ")) ? error.message : "Tool call denied";
const runTool = async (
  t: A.AiTool,
  args: Parameters<A.AiToolGateway["call"]>[1],
  g: A.AiToolGateway | undefined,
  s: AbortSignal,
) => {
  if (!g || g.isRevoked() || s.aborted) return errOut("Tool grant revoked");
  try {
    const res = await g.call(t.name, args, s);
    return { content: [{ type: "text" as const, text: JSON.stringify(res.output ?? null) }] };
  } catch (e) {
    return errOut(safeMsg(e instanceof Error ? e : undefined));
  }
};
export function createScopedMcp(
  provider: McpOverAcpProvider,
  agentCtx: Parameters<McpOverAcpProvider["registerServer"]>[0],
  tools: readonly A.AiTool[],
  grant: A.AiToolGateway | undefined,
  getSid: () => string | undefined,
): { registration: McpServerRegistration; close: () => Promise<void> } {
  const [allow, ac] = [new Set(tools.map((t) => t.name)), new AbortController()];
  const adapter = fromMcpServer(() => {
    const srv = new McpServer({ name: "madarch-operations", version: "1.0.0" });
    for (const t of tools)
      srv.registerTool(t.name, { description: t.description, inputSchema: schemaOf(t) }, (a) =>
        runTool(t, toolArguments.parse(a), grant, ac.signal),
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
