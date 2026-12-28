import assert from "node:assert/strict";
import { serveTest } from "./cli-timeout.ts";
import { startMemoryWebServer } from "./ui-browser-cdp.test.ts";

async function names(url: string): Promise<string[]> {
  return (await (await fetch(`${url}/api/operations`)).json()) as string[];
}

async function counts(url: string, input: unknown, expected = 200): Promise<unknown> {
  const response = await fetch(`${url}/api/operations/invoke?name=graph.counts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
  });
  const body = (await response.json()) as { value?: unknown };
  assert.equal(response.status, expected, JSON.stringify(body));
  return body.value;
}

async function createTaskWithCause(server: Awaited<ReturnType<typeof startMemoryWebServer>>) {
  const causeId = (
    (await server.invoke("requirement.create", {
      requestId: "task-cause",
      identifier: "FR-TASK-CAUSE",
      statement: "Task fixture requirement",
    })) as { value: { entity: { id: string } } }
  ).value.entity.id;
  await assert.rejects(() => server.invoke("task.create", { requestId: "no-cause", title: "Missing cause" }), /422/);
  await assert.rejects(
    () => server.invoke("task.create", { requestId: "unknown-cause", title: "Unknown cause", causeId: "missing" }),
    /422/,
  );
  await server.invoke("task.create", { causeId, requestId: "counts-task-1", title: "Count this task once" });
  const list = await server.invoke("task.list", {});
  const taskId = (list.value as { items: { id: string }[] }).items[0]?.id;
  const task = await server.invoke("task.get", { id: taskId });
  const { outgoing } = task.value as { outgoing: { relationType: string; toId: string }[] };
  assert.ok(outgoing.some((edge) => edge.relationType === "implements" && edge.toId === causeId));
}

serveTest("HTTP graph.counts describes executable input without enumerating collections by default", async () => {
  const server = await startMemoryWebServer();
  const { url } = server;
  try {
    await server.invoke("workspace.create", { name: "Counts", template: "product-management" });
    assert.ok((await names(url)).includes("graph.counts"));
    const response = await fetch(`${url}/api/operations/describe?name=graph.counts`);
    assert.equal(response.status, 200);
    const { inputDescription, inputExample } = (await response.json()) as {
      inputDescription: string;
      inputExample: unknown;
    };
    assert.match(inputDescription, /collections/);
    assert.deepEqual(inputExample, { collections: ["task.list"] });
    assert.deepEqual(await counts(url, inputExample), { "task.list": 0 });
    assert.deepEqual(await counts(url, { collections: [] }), {});
    await counts(url, {}, 422);
    await counts(url, { collections: ["task.get"] }, 422);
    await counts(url, { collections: Array<string>(257).fill("task.list") }, 422);
    await createTaskWithCause(server);
    const input = { collections: ["task.list", "unknown.list", "task.list"] };
    assert.deepEqual(await counts(url, input), { "task.list": 1 });
    await server.invoke("workspace.update-plugins", { disable: ["task"] });
    assert.ok(!(await names(url)).includes("task.list"));
    assert.deepEqual(await counts(url, input), {});
  } finally {
    await server.stop();
  }
});
