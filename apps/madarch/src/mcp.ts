import { mcpClient } from "@madarch/plugin-mcp";

async function reply(adapter: ReturnType<typeof mcpClient>, line: string): Promise<void> {
  const response = await adapter.handleLine(line);
  if (response === undefined) return;
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(response + "\n", (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function runStdio(adapter: ReturnType<typeof mcpClient>): Promise<void> {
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

export const runMcpApp = (client: Parameters<typeof mcpClient>[0]) => runStdio(mcpClient(client));
