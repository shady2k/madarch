import { test } from "node:test";
import assert from "node:assert/strict";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";

function makeObs() {
  const logs: Array<{ message: string; fields: Readonly<Record<string, unknown>> }> = [];
  const obs = {
    logger: () => ({
      log(message: string, fields: Readonly<Record<string, unknown>> = {}) {
        logs.push({ message, fields });
      },
    }),
    logs: { subscribe: () => () => {} },
    metric: () => 0,
  };
  return { obs, logs };
}

void test("CLI never returns or logs arbitrary provider error text and hides invisible ops", async () => {
  const { obs, logs } = makeObs();
  const ops: Operations = {
    list: () => ["echo.read"],
    describe: (name) => (name === "echo.read" ? { name, owner: "echo", description: "Echo" } : undefined),
    invoke: (name) =>
      Promise.reject(new Error(name === "echo.read" ? "TOP_SECRET_STACK_TRACE" : "Operation not found")),
  };
  const runtime = { health: () => ({ live: true, ready: true }), observability: obs, operations: ops };
  const secretFail = await runCli(["invoke", "echo.read", "{}"], runtime);
  assert.deepEqual(secretFail, { exitCode: 1, output: { error: "Operation failed" } });
  const missing = await runCli(["invoke", "echo.missing", "{}"], runtime);
  const invisible = await runCli(["invoke", "echo.hidden", "{}"], runtime);
  assert.deepEqual(missing, { exitCode: 1, output: { error: "Operation not found" } });
  assert.deepEqual(invisible, missing);
  const logged = JSON.stringify(logs);
  assert.equal(logged.includes("TOP_SECRET_STACK_TRACE"), false);
  assert.equal(logged.includes("Operation failed"), true);
});

void test("CLI distinguishes help text format from JSON command output", async () => {
  const { obs } = makeObs();
  const runtime = { health: () => ({ live: true, ready: true }), observability: obs };
  const help = await runCli(["--help"], runtime);
  assert.equal(help.exitCode, 0);
  assert.equal(help.format, "text");
  const status = await runCli(["status"], runtime);
  assert.equal(status.exitCode, 0);
  assert.equal(status.format, undefined);
});

void test("CLI reports readiness from the remote endpoint and keeps JSON results typed", async () => {
  const descriptor = { name: "sample.echo", owner: "sample", description: "Echo", inputExample: { text: "hello" } };
  const client = () => ({
    health: () => Promise.resolve({ live: true, ready: false }),
    list: () => Promise.resolve([descriptor.name]),
    describe: () => Promise.resolve(descriptor),
    invoke: () => Promise.resolve("hello"),
  });
  const run = (args: string[]) => runCli(args, { client });
  assert.deepEqual((await run(["status"])).output, { live: true, ready: false });
  assert.deepEqual((await run(["list"])).output, { operations: [descriptor.name] });
  assert.deepEqual((await run(["describe", descriptor.name])).output, descriptor);
  assert.equal((await run(["invoke", descriptor.name, '{"text":"hello"}'])).output, "hello");
});
