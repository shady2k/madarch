import { z } from "zod";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import { graphCountsInput, graphCountsResult, graphOperation } from "../../packages/contracts/graph/src/operations.ts";
import { graphRow, graphValue, type GraphValue } from "../../packages/contracts/graph/src/graph-values.ts";
import assert from "node:assert/strict";
import { serveTest } from "../cli-timeout.ts";
import { startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

async function login(url: string): Promise<string> {
  const response = await fetch(`${url}/api/auth/local`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: "{}",
  });
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  return cookie;
}

async function names(url: string, cookie: string): Promise<string[]> {
  const result = graphValue.parse(await (await fetch(`${url}/api/operations`, { headers: { cookie } })).json());
  assert.ok(Array.isArray(result) && result.every((name) => typeof name === "string"));
  return result;
}

async function counts(url: string, cookie: string, input: GraphValue, expected = 200) {
  const response = await fetch(`${url}/api/operations/invoke?name=${graphOperation.counts.name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke", origin: url, cookie },
    body: JSON.stringify(input),
  });
  const body = graphValue.parse(await response.json());
  assert.equal(response.status, expected, JSON.stringify(body));
  return expected === 200 ? graphCountsResult.parse(graphRow.parse(body).value) : undefined;
}

const taskGet = defineEntityTestOperation("task.get", z.object({ outgoing: graphRow.array() }));
async function createTaskWithCause(server: Awaited<ReturnType<typeof startBrowserServer>>) {
  const call = browserWorkspaceCalls(server);
  const causeId = (
    await call(ops.requirement.create, {
      requestId: "task-cause",
      identifier: "FR-TASK-CAUSE",
      statement: "Task fixture requirement",
    })
  ).value.entity.id;
  await assert.rejects(() => call(ops.task.create, { requestId: "no-cause", title: "Missing cause" }), /422/);
  await assert.rejects(
    () => call(ops.task.create, { requestId: "unknown-cause", title: "Unknown cause", causeId: "missing" }),
    /422/,
  );
  await call(ops.task.create, { causeId, requestId: "counts-task-1", title: "Count this task once" });
  const list = await call(ops.task.list, {});
  const taskId = list.items[0]?.id;
  assert.ok(taskId);
  const task = await call(taskGet, { id: taskId });
  const { outgoing } = task;
  assert.ok(outgoing.some((edge) => edge.relationType === "implements" && edge.toId === causeId));
}

serveTest("HTTP graph.counts describes executable input without enumerating collections by default", async () => {
  const server = await startBrowserServer(PG_URL);
  const { url } = server;
  try {
    const cookie = await login(url);
    await browserWorkspaceCalls(server)(ops.create, { name: "Counts", template: "product-management" });
    assert.ok((await names(url, cookie)).includes(graphOperation.counts.name));
    const response = await fetch(`${url}/api/operations/describe?name=${graphOperation.counts.name}`, {
      headers: { cookie },
    });
    assert.equal(response.status, 200);
    const described = graphRow.parse(await response.json());
    assert.ok(typeof described.inputDescription === "string");
    assert.match(described.inputDescription, /collections/);
    const inputExample = graphCountsInput.parse(described.inputExample);
    assert.deepEqual(inputExample, { collections: ["task.list"] });
    assert.deepEqual(await counts(url, cookie, { collections: [] }), {});
    await counts(url, cookie, {}, 422);
    assert.deepEqual(await counts(url, cookie, { collections: ["task.get"] }), {});
    await counts(url, cookie, { collections: [""] }, 422);
    await counts(url, cookie, { collections: Array<string>(257).fill("task.list") }, 422);
    assert.deepEqual(await counts(url, cookie, inputExample), { "task.list": 0 });
    await createTaskWithCause(server);
    const input = { collections: [ops.task.list.name, "unknown.list", ops.task.list.name] };
    assert.deepEqual(await counts(url, cookie, input), { "task.list": 1 });
    await browserWorkspaceCalls(server)(ops.updatePlugins, { disable: ["task"] });
    assert.ok(!(await names(url, cookie)).includes(ops.task.list.name));
    assert.deepEqual(await counts(url, cookie, input), {});
  } finally {
    await server.stop();
  }
});
