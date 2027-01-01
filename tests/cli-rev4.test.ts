import { test } from "node:test";
import assert from "node:assert/strict";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import type { Logger } from "../packages/plugin-api/src/index.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";

type LogFields = NonNullable<Parameters<Logger["log"]>[1]>;

function makeObs() {
  const logs: Array<{ message: string; fields: LogFields }> = [];
  const obs = {
    logger: () => ({
      log(message: string, fields: LogFields = {}) {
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
  const descriptor = { name: "echo.read", owner: "echo", description: "Echo" };
  const catalog = new Map([[descriptor.name, descriptor]]);
  const ops: Operations = {
    list: () => [...catalog.keys()],
    describe: (name) => catalog.get(name),
    invoke: (name) => Promise.reject(new Error(catalog.has(name) ? "TOP_SECRET_STACK_TRACE" : "Operation not found")),
  };
  const runtime = { health: () => ({ live: true, ready: true }), observability: obs, operations: ops };
  const secretFail = await runCli(["invoke", "echo.read", "{}", "--json"], runtime);
  assert.equal(secretFail.exitCode, 1);
  assert.equal((secretFail.output as { ok: boolean; error: { message: string } }).ok, false);
  assert.equal((secretFail.output as { error: { message: string } }).error.message, "Operation failed");
  const missing = await runCli(["invoke", "echo.missing", "{}", "--json"], runtime);
  const invisible = await runCli(["invoke", "echo.hidden", "{}", "--json"], runtime);
  assert.equal(missing.exitCode, 1);
  assert.equal((missing.output as { error: { message: string } }).error.message, "Operation not found");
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
  const status = await runCli(["status", "--json"], runtime);
  assert.equal(status.exitCode, 0);
  assert.equal(status.format, undefined);
  const statusText = await runCli(["status"], runtime);
  assert.equal(statusText.exitCode, 0);
  assert.equal(statusText.format, "text");
  assert.equal(statusText.stream, "stdout");
});

void test("CLI reports readiness from the remote endpoint and keeps JSON results typed", async () => {
  const descriptor = { name: "sample.echo", owner: "sample", description: "Echo", inputExample: { text: "hello" } };
  const client = () => ({
    health: () => Promise.resolve({ live: true, ready: false }),
    list: () => Promise.resolve([descriptor.name]),
    describe: () => Promise.resolve(descriptor),
    invoke: () => Promise.resolve("hello"),
  });
  const status = () => Promise.resolve({ live: true, ready: false });
  const run = (args: string[]) => runCli(args, { client, status });
  assert.deepEqual((await run(["status", "--json"])).output, { ok: true, data: { live: true, ready: false } });
  assert.deepEqual((await run(["list", "--json"])).output, { ok: true, data: { operations: [descriptor.name] } });
  assert.deepEqual((await run(["describe", descriptor.name, "--json"])).output, { ok: true, data: descriptor });
  assert.deepEqual((await run(["invoke", descriptor.name, '{"text":"hello"}', "--json"])).output, {
    ok: true,
    data: "hello",
  });
});
