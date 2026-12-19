import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import type { Graph } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

const latch = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
test("isolates scopes, cursors, and revocation during read and write", async () => {
  const data = new Map<string, string[]>();
  const entered = latch(),
    resume = latch();
  let pause = false;
  const backend: Graph = {
    async apply(scope, _requestId, changes, signal) {
      if (pause) {
        entered.release();
        await resume.promise;
      }
      signal.throwIfAborted();
      data.set(
        scope.graphId,
        changes.map((change) => String(change.value)),
      );
    },
    async read(scope, query, signal) {
      if (pause) {
        entered.release();
        await resume.promise;
      }
      signal.throwIfAborted();
      const items = data.get(scope.graphId) ?? [];
      return {
        items: query.cursor ? items.slice(1) : items.slice(0, 1),
        ...(items.length > 1 && !query.cursor ? { cursor: "next" } : {}),
      };
    },
  };
  let controller = new AbortController();
  let id = "a";
  let revision = "1";
  const permissions = ["graph.read", "graph.apply"];
  const provider = () => ({
    scope: { graphId: id, subject: "alice", revision },
    permissions,
    signal: controller.signal,
  });
  const plugin: Plugin = {
    manifest: { id: "graph", requires: [], provides: [graph.name] },
    setup(ctx) {
      ctx.provide(graph, backend);
    },
  };
  const kernel = createKernel({
    plugins: [plugin, createOperations(provider)],
    grants: { graph: { provide: [graph.name] }, operations: { read: [graph.name], provide: [operations.name] } },
  });
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    assert.deepEqual(ops.list(), permissions);
    await ops.invoke("graph.apply", {
      requestId: "1",
      changes: [
        { kind: "node", value: "a1" },
        { kind: "node", value: "a2" },
      ],
    });
    const page = (await ops.invoke("graph.read", {})) as { items: string[]; cursor: string };
    assert.deepEqual(page.items, ["a1"]);
    id = "b";
    assert.deepEqual(((await ops.invoke("graph.read", {})) as { items: string[] }).items, []);
    await assert.rejects(ops.invoke("graph.read", { cursor: page.cursor }));
    id = "a";
    revision = "2";
    await assert.rejects(ops.invoke("graph.read", { cursor: page.cursor }));
    pause = true;
    const writing = ops.invoke("graph.apply", { requestId: "2", changes: [{ kind: "node", value: "bad" }] });
    await entered.promise;
    controller.abort();
    resume.release();
    await assert.rejects(writing);
    assert.deepEqual(data.get("a"), ["a1", "a2"]);
    controller = new AbortController();
    pause = false;
    assert.equal(ops.describe("storage.v1"), undefined);
    await assert.rejects(ops.invoke("storage.v1", {}));
  });
  await kernel.stop();
});
