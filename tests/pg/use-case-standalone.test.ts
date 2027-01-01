import { z } from "zod";
import { graphRow, type GraphRow } from "../../packages/contracts/graph/src/index.ts";
import { browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import { defineEntityTestOperation, entityWriteReply } from "../../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { callApp, withAppServer } from "../../test-support/app-server.ts";
import { test } from "node:test";
import { SERVE_TEST_TIMEOUT_MS } from "../cli-timeout.ts";

const env = { MADARCH_PG_URL: process.env.MADARCH_TEST_PG_URL };
const steps = JSON.stringify([{ id: "request", order: 1, from: "client", to: "app", label: "Request" }]);

const useCaseReply = z.object({
  entity: graphRow.and(z.object({ id: z.string(), steps: z.string().nullable(), version: z.number() })),
});
const getUseCase = defineEntityTestOperation("use-case.get", useCaseReply);
const updateUseCase = defineEntityTestOperation("use-case.update", graphRow);
const issueReply = z.object({
  error: z.string(),
  code: z.string(),
  issues: z.array(z.object({ path: z.string(), code: z.string(), fix: z.string() })),
});

function cliCall(origin: string, cookie: string, op: { readonly name: string }, input: GraphRow) {
  return callApp(origin, ["invoke", op.name, JSON.stringify(input)], cookie);
}

async function createEntity(origin: string, cookie: string, input: GraphRow) {
  const created = await cliCall(origin, cookie, ops.softwareSystem.create, input);
  assert.equal(created.status, 0, JSON.stringify(created.output));
  return entityWriteReply.parse(created.output).value.entity.id;
}

async function createAndClear(origin: string, cookie: string) {
  const call = (op: { readonly name: string }, input: GraphRow) => cliCall(origin, cookie, op, input);
  const ownerId = await createEntity(origin, cookie, {
    name: "Example system",
    requestId: "create-system",
  });
  const clientId = await createEntity(origin, cookie, {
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
  const rejected = await call(ops.useCase.create, { ...input, requestId: "missing-owner" });
  assert.equal(rejected.status, 1);
  const created = await call(ops.useCase.create, { ...input, ownerId, requestId: "create" });
  assert.equal(created.status, 0, JSON.stringify(created.output));
  const { id } = entityWriteReply.parse(created.output).value.entity;
  const get = async () => {
    const result = await call(getUseCase, { id });
    assert.equal(result.status, 0);
    return useCaseReply.parse(result.output).entity;
  };
  assert.equal((await get()).steps, steps);
  const updated = await call(updateUseCase, { id, requestId: "clear", patch: { steps: null } });
  assert.equal(updated.status, 0);
  const cleared = await get();
  assert.equal(cleared.steps, null);
  const invalid = await call(updateUseCase, { id, requestId: "invalid", patch: { steps, unexpected: true } });
  assertUnknownPatchField(invalid);
  assert.deepEqual(await get(), cleared);
}

function assertUnknownPatchField(invalid: Awaited<ReturnType<typeof callApp>>) {
  assert.equal(invalid.status, 1);
  const failure = issueReply.parse(invalid.output);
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
        const seeded = await cliCall(origin, cookie, ops.create, { name: "Smoke", template: "product-management" });
        assert.equal(seeded.status, 0, JSON.stringify(seeded.output));
        const list = await callApp(origin, ["list"], cookie);
        assert.equal(list.status, 0, JSON.stringify(list.output));
        assert.ok(z.array(z.string()).parse(list.output).includes(updateUseCase.name));
        const description = await callApp(origin, ["describe", updateUseCase.name], cookie);
        assert.equal(description.status, 0);
        assert.equal(z.object({ name: z.string() }).parse(description.output).name, updateUseCase.name);
        await createAndClear(origin, cookie);
      },
      { compiled: true },
    );
  },
);
