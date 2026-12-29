import assert from "node:assert/strict";
import { callApp, withAppServer } from "../../test-support/app-server.ts";
import { test } from "node:test";
import { SERVE_TEST_TIMEOUT_MS } from "../cli-timeout.ts";

const env = { MADARCH_PG_URL: process.env.MADARCH_TEST_PG_URL };
const steps = JSON.stringify([{ id: "request", order: 1, from: "client", to: "app", label: "Request" }]);

type Entity = { id: string; steps: string | null; version: number };

async function createEntity(origin: string, cookie: string, op: string, input: object) {
  const created = await callApp(origin, ["invoke", op, JSON.stringify(input)], cookie);
  assert.equal(created.status, 0, JSON.stringify(created.output));
  return (created.output as { value: { entity: Entity } }).value.entity.id;
}

async function createAndClear(origin: string, cookie: string) {
  const invoke = (action: string, input: object) =>
    callApp(origin, ["invoke", `use-case.${action}`, JSON.stringify(input)], cookie);
  const ownerId = await createEntity(origin, cookie, "software-system.create", {
    name: "Example system",
    requestId: "create-system",
  });
  const clientId = await createEntity(origin, cookie, "software-system.create", {
    name: "Client system",
    requestId: "create-client",
  });
  const input = {
    name: "Example",
    goal: "Example goal",
    participants: JSON.stringify([
      { id: "client", label: "Client", targetRef: clientId },
      { id: "app", label: "App", targetRef: ownerId },
    ]),
    identifier: "UC-1",
    steps,
  };
  const rejected = await invoke("create", { ...input, requestId: "missing-owner" });
  assert.equal(rejected.status, 1);
  const created = await invoke("create", { ...input, ownerId, requestId: "create" });
  assert.equal(created.status, 0, JSON.stringify(created.output));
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
  assertUnknownPatchField(invalid);
  assert.deepEqual(await get(), cleared);
}

function assertUnknownPatchField(invalid: { status: number; output: unknown }) {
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
    failure.issues.some((issue) => issue.code === "additionalProperties" && issue.path === '$.patch["<field>"]'),
  );
  assert.ok(failure.issues.every((issue) => issue.fix.trim().length > 0));
}

void test(
  "compiled app discovers use-case.update and clears steps through its standalone schema",
  { timeout: SERVE_TEST_TIMEOUT_MS },
  async () => {
    if (!env.MADARCH_PG_URL) throw new Error("MADARCH_TEST_PG_URL is required");
    await withAppServer(
      env,
      async ({ origin }) => {
        const login = await fetch(`${origin}/api/auth/local`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: "{}",
        });
        assert.equal(login.status, 204);
        const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
        assert.ok(cookie);
        const seeded = await callApp(
          origin,
          ["invoke", "workspace.create", JSON.stringify({ name: "Smoke", template: "product-management" })],
          cookie,
        );
        assert.equal(seeded.status, 0, JSON.stringify(seeded.output));
        const list = await callApp(origin, ["list"], cookie);
        assert.equal(list.status, 0, JSON.stringify(list.output));
        assert.ok((list.output as string[]).includes("use-case.update"));
        const description = await callApp(origin, ["describe", "use-case.update"], cookie);
        assert.equal(description.status, 0);
        assert.equal((description.output as { name: string }).name, "use-case.update");
        await createAndClear(origin, cookie);
      },
      { compiled: true },
    );
  },
);
