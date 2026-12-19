import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { DEV_WORKSPACE_PRESET, createDevWorkspace, devWorkspace } from "../plugins/preset/dev-workspace/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createMcp, mcp, type JsonRpcResponse, type McpAdapter } from "../plugins/interface/mcp/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

type WithMcp = <R>(fn: (adapter: McpAdapter) => R | Promise<R>) => Promise<R>;

const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

async function setup(permissions: readonly string[] = DEV_WORKSPACE_PRESET.permissions) {
  const graphHarness = createMemoryGraph();
  const host = createTestHost("alice", "graph-a", permissions);
  const kernel = createKernel({
    plugins: [
      graphHarness.plugin,
      createEntityTask({ resolveScope }),
      createEntityAdr({ resolveScope }),
      createEntityDiagram({ resolveScope }),
      createEntityComponent({ resolveScope }),
      createDevWorkspace({ resolveScope }),
      createOperations({ host, providers: DEV_WORKSPACE_PRESET.providerBindings }),
      createMcp({ serverName: "madarch-test", serverVersion: "0.1.0" }),
    ],
    grants: {
      "memory-graph": { read: [], provide: ["graph.v1"] },
      ...DEV_WORKSPACE_PRESET.grants,
      operations: {
        read: [entityTask.name, entityAdr.name, entityDiagram.name, entityComponent.name, devWorkspace.name],
        provide: [operations.name],
      },
      mcp: { read: [operations.name], provide: [mcp.name] },
    },
  });
  await kernel.start();
  const withMcp: WithMcp = (fn) => kernel.use(mcp, fn);
  return { kernel, host, withMcp };
}

function toolNames(res: JsonRpcResponse | undefined): string[] {
  return (res?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
}

async function rpc(withMcp: WithMcp, id: string | number, method: string, params?: unknown, signal?: AbortSignal) {
  return withMcp((a) => a.handle({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }, signal));
}

async function checkInitializeAndList(withMcp: WithMcp, host: ReturnType<typeof createTestHost>): Promise<void> {
  const init = await rpc(withMcp, 1, "initialize", { protocolVersion: "2024-11-05" });
  assert.deepEqual(init?.result, {
    protocolVersion: "2024-11-05",
    capabilities: { tools: {} },
    serverInfo: { name: "madarch-test", version: "0.1.0" },
  });
  assert.equal(await withMcp((a) => a.handle({ jsonrpc: "2.0", method: "notifications/initialized" })), undefined);
  assert.deepEqual((await rpc(withMcp, 2, "ping"))?.result, {});
  const names = toolNames(await rpc(withMcp, 3, "tools/list"));
  assert.deepEqual(names, ["operations.list", "operations.describe", "operations.invoke"]);
  const listed = await rpc(withMcp, 4, "tools/call", { name: "operations.list" });
  assert.deepEqual((listed?.result as { structuredContent: unknown }).structuredContent, {
    operations: await withMcp((a) => a.list()),
  });
  host.revokeAll();
  assert.deepEqual(toolNames(await rpc(withMcp, 5, "tools/list")), names);
  assert.deepEqual(await withMcp((a) => a.list()), []);
}

async function checkDelegation(withMcp: WithMcp, host: ReturnType<typeof createTestHost>): Promise<void> {
  assert.ok((await withMcp((a) => a.list())).includes("dev.seed"));
  assert.equal((await withMcp((a) => a.describe("task.list")))?.owner, "task");
  assert.equal((await withMcp((a) => a.describe("adr.list")))?.owner, "adr");
  const seeded = await rpc(withMcp, "c1", "tools/call", {
    name: "operations.invoke",
    arguments: { name: "dev.seed", input: { requestId: "s1" } },
  });
  assert.equal((seeded?.result as { isError?: boolean }).isError, undefined);
  const req = JSON.stringify({
    jsonrpc: "2.0",
    id: "c2",
    method: "tools/call",
    params: { name: "adr.search", arguments: { query: "ADR" } },
  });
  const line = await withMcp((a) => a.handleLine(req));
  const parsed = JSON.parse(line ?? "{}") as JsonRpcResponse;
  const total = (parsed.result as { structuredContent?: { total: number } }).structuredContent?.total ?? 0;
  assert.ok(total >= 4);
  host.revokeAll();
  const denied = await rpc(withMcp, "c3", "tools/call", { name: "task.list", arguments: {} });
  assert.equal((denied?.result as { isError?: boolean }).isError, true);
}

function errCode(res: JsonRpcResponse | undefined): number | undefined {
  return res?.error?.code;
}

async function checkErrorsAndAbort(withMcp: WithMcp): Promise<void> {
  const line = await withMcp((a) => a.handleLine("{bad-json"));
  assert.equal(errCode(JSON.parse(line ?? "{}") as JsonRpcResponse), -32700);
  assert.equal(errCode(await withMcp((a) => a.handle({ jsonrpc: "1.0", id: 1, method: "ping" }))), -32600);
  assert.equal(errCode(await rpc(withMcp, 2, "tools/call", {})), -32602);
  assert.equal(errCode(await rpc(withMcp, 3, "nope/run")), -32601);
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(errCode(await rpc(withMcp, 4, "ping", undefined, aborted.signal)), -32001);
}

void describe("plugins/interface/mcp", () => {
  void it("handles initialize, notifications, ping, and visibility-scoped tools/list", async () => {
    const { kernel, host, withMcp } = await setup(["task.read", "adr.read"]);
    try {
      await checkInitializeAndList(withMcp, host);
    } finally {
      await kernel.stop();
    }
  });

  void it("delegates list, describe, invoke, and tools/call strictly through operations.v1", async () => {
    const { kernel, host, withMcp } = await setup();
    try {
      await checkDelegation(withMcp, host);
    } finally {
      await kernel.stop();
    }
  });

  void it("returns standard JSON-RPC errors, aborts caller signals, and stops cleanly", async () => {
    const { kernel, withMcp } = await setup();
    await checkErrorsAndAbort(withMcp);
    const adapter = await withMcp((a) => a);
    await kernel.stop();
    assert.throws(() => adapter.list(), /MCP adapter stopped/);
    assert.equal((await adapter.handle({ jsonrpc: "2.0", id: 5, method: "ping" }))?.error?.code, -32000);
  });
});
