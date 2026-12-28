import { mcp } from "@madarch/contract-mcp";
import { readOperationValidationIssues } from "@madarch/contract-operations";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { invokeTool, listTools } from "./tools.ts";

function failureText(error: unknown): string {
  const issues = readOperationValidationIssues(error);
  if (!issues?.length) return "Operation unavailable. Check the input and pairing.";
  const summaries = [...new Set(issues.map((issue) => issue.message))].join("; ");
  const details = issues.map((issue) => `${issue.path} (${issue.code}): ${issue.message}; ${issue.fix}`);
  return [`Invalid input: ${summaries}`, ...details].join("\n");
}

function createServer(ops: Parameters<typeof listTools>[0], withSpan?: PluginContext["withSpan"]): McpServer {
  const server = new McpServer({ name: "madarch-mcp", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.server.setRequestHandler("tools/list", () => listTools(ops));
  server.server.setRequestHandler("tools/call", async ({ params }, { mcpReq: { signal } }) => {
    try {
      const run = () => invokeTool(ops, params.name, params.arguments ?? {}, signal);
      const output = await (withSpan ? withSpan("request.mcp", run, { requestId: crypto.randomUUID() }) : run());
      const structuredContent =
        output && typeof output === "object" && !Array.isArray(output)
          ? (output as Record<string, unknown>)
          : undefined;
      return {
        content: [{ type: "text", text: JSON.stringify(output ?? null) }],
        ...(structuredContent ? { structuredContent } : {}),
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: failureText(error) }],
        isError: true,
      };
    }
  });
  return server;
}

export async function runMcp(ops: Parameters<typeof listTools>[0]): Promise<void> {
  await createServer(ops).connect(new StdioServerTransport());
}

export function createMcp(): Plugin {
  return {
    manifest: { version: "0.1.0", id: "mcp", requires: [], provides: [mcp] },
    setup(ctx) {
      ctx.provide(mcp, {
        http: {
          async handle(request, scopedOps) {
            if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
            const server = createServer(scopedOps, ctx.withSpan);
            const transport = new WebStandardStreamableHTTPServerTransport({
              sessionIdGenerator: undefined,
              enableJsonResponse: true,
            });
            try {
              await server.connect(transport);
              return await transport.handleRequest(request);
            } finally {
              await server.close();
            }
          },
        },
      });
    },
  };
}
