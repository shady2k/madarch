import assert from "node:assert/strict";
import { callApp, withAppServer } from "../test-support/app-server.ts";
import { serveTest } from "./cli-timeout.ts";

const workspace = { id: "use-case-standalone", plugins: ["graph", "product-management", "use-case"] };
const access = {
  principal: { id: "contract-test" },
  workspaceId: workspace.id,
  revision: "1",
  permissions: ["use-case.read", "use-case.write"],
};
const env = { MADARCH_GRAPH: "memory", MADARCH_CONTRACT_MODE: "strict", MADARCH_HOST_ACCESS: JSON.stringify(access) };
const steps = JSON.stringify([{ id: "request", order: 1, from: "client", to: "app", label: "Request" }]);

type Entity = { id: string; steps: string | null; version: number };

async function createAndClear(origin: string) {
  const invoke = (action: string, input: object) =>
    callApp(origin, ["invoke", `use-case.${action}`, JSON.stringify(input)]);
  const created = await invoke("create", { requestId: "create", name: "Example", identifier: "UC-1", steps });
  assert.equal(created.status, 0);
  const { id } = (created.output as { value: { entity: Entity } }).value.entity;
  const get = async () => {
    const result = await invoke("get", { id });
    assert.equal(result.status, 0);
    return (result.output as { entity: Entity }).entity;
  };
  assert.equal((await get()).steps, steps);
  const updated = await invoke("update", { id, requestId: "clear", patch: { steps: null } });
  assert.equal(updated.status, 0);
  const cleared = await get();
  assert.equal(cleared.steps, null);
  const invalid = await invoke("update", { id, requestId: "invalid", patch: { steps, unexpected: true } });
  assert.equal(invalid.status, 1);
  const failure = invalid.output as {
    error: string;
    code: string;
    issues: { path: string; code: string; fix: string }[];
  };
  assert.equal(failure.code, "validation");
  assert.match(failure.error, /^Invalid input: unknown field/);
  assert.doesNotMatch(failure.error, /unexpected/);
  assert.ok(
    failure.issues.some((issue) => issue.path === "$.patch.unexpected" && issue.code === "additionalProperties"),
  );
  assert.ok(failure.issues.every((issue) => issue.fix.trim().length > 0));
  assert.deepEqual(await get(), cleared);
}

serveTest("compiled app discovers use-case.update and clears steps through its standalone schema", async () => {
  await withAppServer(
    env,
    async ({ origin }) => {
      const list = await callApp(origin, ["list"]);
      assert.equal(list.status, 0);
      assert.ok((list.output as string[]).includes("use-case.update"));
      const description = await callApp(origin, ["describe", "use-case.update"]);
      assert.equal(description.status, 0);
      assert.equal((description.output as { name: string }).name, "use-case.update");
      await createAndClear(origin);
    },
    { compiled: true, workspace },
  );
});
