import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { invokeTool, listTools } from "./tools.ts";

export async function runMcp(ops: Parameters<typeof listTools>[0]): Promise<void> {
  const server = new McpServer({ name: "madarch-mcp", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.server.setRequestHandler("tools/list", () => listTools(ops));
  server.server.setRequestHandler("tools/call", async ({ params }, { mcpReq: { signal } }) => {
    try {
      const output = await invokeTool(ops, params.name, params.arguments ?? {}, signal);
      const structuredContent =
        output && typeof output === "object" && !Array.isArray(output)
          ? (output as Record<string, unknown>)
          : undefined;
      return {
        content: [{ type: "text", text: JSON.stringify(output ?? null) }],
        ...(structuredContent ? { structuredContent } : {}),
      };
    } catch {
      return {
        content: [{ type: "text", text: "Operation unavailable. Check the input and pairing." }],
        isError: true,
      };
    }
  });
  await server.connect(new StdioServerTransport());
}
