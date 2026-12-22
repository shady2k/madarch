import type { createKernel } from "@madarch/kernel";
import { mcp, type McpAdapter } from "@madarch/plugin-mcp";

type AppKernel = ReturnType<typeof createKernel>;

export async function runMcpApp(args: readonly string[], kernel: AppKernel): Promise<void> {
  if (args.length > 1) {
    console.error("Usage: madarch mcp (newline-delimited JSON-RPC over stdio)");
    process.exitCode = args.length === 2 && args[1] === "--help" ? 0 : 1;
    return;
  }
  try {
    await kernel.start();
    if (!kernel.health().ready) throw new Error("MCP host failed to start");
    await kernel.use(mcp, runStdio);
  } finally {
    await kernel.stop();
  }
}

async function reply(adapter: McpAdapter, line: string): Promise<void> {
  const response = await adapter.handleLine(line);
  if (response === undefined) return;
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(response + "\n", (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function runStdio(adapter: McpAdapter): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of process.stdin) {
    buffer += decoder.decode(bytes as Uint8Array, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) await reply(adapter, line);
  }
  buffer += decoder.decode();
  if (buffer) await reply(adapter, buffer);
}
