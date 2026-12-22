import assert from "node:assert/strict";
import { test } from "node:test";

export async function withMcpProcess<T>(
  bin: string[],
  env: NodeJS.ProcessEnv,
  use: (call: (method: string, params?: object) => Promise<unknown>) => Promise<T>,
) {
  const proc = Bun.spawn([...bin, "mcp"], { env, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let id = 0;
  async function call(method: string, params?: object) {
    await proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    while (!buffer.includes("\n")) {
      const part = await reader.read();
      assert.ok(!part.done, "MCP closed before responding");
      buffer += decoder.decode(part.value, { stream: true });
    }
    const boundary = buffer.indexOf("\n");
    const reply = JSON.parse(buffer.slice(0, boundary)) as { id: number; error?: unknown; result?: unknown };
    buffer = buffer.slice(boundary + 1);
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined);
    return reply.result;
  }
  try {
    const init = await call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    assert.ok(init);
    await proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return await use(call);
  } finally {
    await proc.stdin.end();
    await proc.exited;
    reader.releaseLock();
  }
}

void test("the MCP executable negotiates the SDK stdio protocol", async () => {
  await withMcpProcess([process.execPath, "apps/madarch/src/main.ts"], process.env, async (call) => {
    assert.deepEqual(await call("ping"), {});
  });
});
