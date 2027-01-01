import { z } from "zod";
import { graphValue, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { CLI_PROCESS_TIMEOUT_MS, cliTest } from "./cli-timeout.ts";

const stdioReply = z.object({ id: z.number(), error: graphValue.optional(), result: graphValue.optional() });

function killOnTimeout(proc: { kill: () => void }) {
  return setTimeout(() => {
    proc.kill();
  }, CLI_PROCESS_TIMEOUT_MS);
}

export async function withMcpProcess<T>(
  bin: string[],
  env: NodeJS.ProcessEnv,
  use: (call: (method: string, params?: object) => Promise<GraphValue | undefined>) => Promise<T>,
) {
  const proc = Bun.spawn([...bin, "mcp"], { env, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const watchdog = killOnTimeout(proc);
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
    const reply = stdioReply.parse(JSON.parse(buffer.slice(0, boundary)));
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
    await closeMcp(proc, watchdog, reader);
  }
}

async function closeMcp(
  proc: { stdin: Pick<Bun.FileSink, "end">; exited: Promise<number> },
  watchdog: ReturnType<typeof setTimeout>,
  reader: ReadableStreamDefaultReader<Uint8Array>,
) {
  try {
    await proc.stdin.end();
    await proc.exited;
  } finally {
    clearTimeout(watchdog);
    reader.releaseLock();
  }
}

cliTest("the MCP executable negotiates the SDK stdio protocol", async () => {
  await withMcpProcess([process.execPath, "apps/madarch/src/main.ts"], process.env, async (call) => {
    assert.deepEqual(await call("ping"), {});
  });
});
