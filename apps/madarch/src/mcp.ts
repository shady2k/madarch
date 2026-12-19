import type { McpAdapter } from "@madarch/plugin-mcp";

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

export async function runStdio(adapter: McpAdapter): Promise<void> {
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
