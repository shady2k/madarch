import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { CLI_PROCESS_TIMEOUT_MS, CLI_TEST_TIMEOUT_MS } from "./cli-timeout.ts";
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

function withPreload(code: string, run: (preload: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "madarch-cli-rev4-"));
  const preload = path.join(dir, "preload.ts");
  writeFileSync(preload, code, "utf8");
  try {
    run(preload);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const FAIL_PRELOAD = `
  import { mock } from "bun:test";
  mock.module("@madarch/plugin-operations", () => ({
    createOperations: () => ({
      manifest: { id: "operations", requires: [], provides: ["operations"] },
      setup: () => { throw new Error("MANDATORY_SETUP_BOOM"); },
    }),
  }));
`;

const SAMPLE_PRELOAD = `
  import { mock } from "bun:test";
  import { createOperations as realCreate } from ${JSON.stringify(path.resolve("plugins/platform/operations/src/index.ts"))};
  const token = { name: "sample.operations", version: "1.0.0" };
  const signal = new AbortController().signal;
  const host = {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "ws-1",
      revision: "1",
      permissions: ["sample.echo", "sample.void", "sample.fail"],
      opaque: {},
      signal,
    }),
    subscribe: () => () => {},
  };
  const textSchema = {
    parse: (input: unknown) => {
      const text = typeof input === "object" && input !== null ? (input as { text?: unknown }).text : undefined;
      if (typeof text !== "string") throw new Error("bad");
      return { text };
    },
  };
  const okSchema = { parse: (input: unknown) => input };
  const providerPlugin = {
    manifest: { id: "sample", requires: [], provides: [token.name] },
    setup: (ctx: { provide: (t: typeof token, v: unknown) => void }) => {
      ctx.provide(token, {
        owner: "sample",
        prefix: "sample",
        operations: [
          {
            name: "sample.echo",
            description: "Return text string",
            permission: "sample.echo",
            inputDescription: "Object with string field text",
            inputExample: { text: "hello" },
            inputSchema: textSchema,
            handler: async (i: unknown) => (i as { text: string }).text,
          },
          {
            name: "sample.void",
            description: "Return undefined",
            permission: "sample.void",
            inputExample: {},
            inputSchema: okSchema,
            handler: async () => undefined,
          },
          {
            name: "sample.fail",
            description: "Throw secret",
            permission: "sample.fail",
            inputExample: {},
            inputSchema: okSchema,
            handler: async () => { throw new Error("SECRET_CLI_BOOM"); },
          },
        ],
      });
    },
  };
  mock.module("@madarch/plugin-operations", () => ({
    createOperations: () => realCreate({ host, providers: [{ token, owner: "sample", prefix: "sample" }] }),
  }));
  const realKernelMod = await import(${JSON.stringify(path.resolve("packages/kernel/src/bootstrap.ts"))});
  mock.module("@madarch/kernel", () => ({
    ...realKernelMod,
    createKernel: (opts: { plugins?: unknown[]; grants?: Record<string, unknown> }) =>
      realKernelMod.createKernel({
        ...opts,
        plugins: [providerPlugin, ...(opts.plugins ?? [])],
        grants: {
          ...opts.grants,
          sample: { provide: [token.name] },
          operations: { read: [token.name], provide: ["operations"] },
        },
      }),
  }));
`;

void test(
  "executable CLI reports live=true ready=false when mandatory plugin setup throws",
  { timeout: CLI_TEST_TIMEOUT_MS },
  () => {
    withPreload(FAIL_PRELOAD, (file) => {
      const run = (args: string[]) =>
        spawnSync("bun", ["--preload", file, "apps/madarch/src/main.ts", ...args], {
          encoding: "utf8",
          timeout: CLI_PROCESS_TIMEOUT_MS,
        });
      const st = run(["status"]);
      assert.equal(st.status, 0, st.stderr);
      assert.equal(st.stdout.includes("MANDATORY_SETUP_BOOM"), false);
      assert.deepEqual(JSON.parse(st.stdout), {
        live: true,
        ready: false,
        metrics: { "activation.cleanup_failure": 0 },
      });
      const help = run(["--help"]);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /list -> describe -> invoke/);
      const list = run(["list"]);
      assert.equal(list.status, 1);
      assert.deepEqual(JSON.parse(list.stdout), { error: "Operations service unavailable" });
    });
  },
);

void test(
  "executable CLI supports list -> describe -> invoke and valid JSON for string and undefined",
  { timeout: CLI_TEST_TIMEOUT_MS },
  () => {
    withPreload(SAMPLE_PRELOAD, (file) => {
      const run = (args: string[]) =>
        spawnSync("bun", ["--preload", file, "apps/madarch/src/main.ts", ...args], {
          encoding: "utf8",
          timeout: CLI_PROCESS_TIMEOUT_MS,
        });
      const listRes = run(["list"]);
      assert.equal(listRes.status, 0, listRes.stderr);
      const names = JSON.parse(listRes.stdout) as string[];
      assert.deepEqual(names, ["sample.echo", "sample.void", "sample.fail"]);
      const descRes = run(["describe", names[0] ?? ""]);
      assert.equal(descRes.status, 0, descRes.stderr);
      const desc = JSON.parse(descRes.stdout) as { inputDescription: string; inputExample: unknown };
      assert.equal(desc.inputDescription, "Object with string field text");
      assert.deepEqual(desc.inputExample, { text: "hello" });
      const invStr = run(["invoke", names[0] ?? "", JSON.stringify(desc.inputExample)]);
      assert.equal(invStr.status, 0, invStr.stderr);
      assert.equal(invStr.stdout.trim(), '"hello"');
      assert.equal(JSON.parse(invStr.stdout), "hello");
      const invVoid = run(["invoke", "sample.void", "{}"]);
      assert.equal(invVoid.status, 0, invVoid.stderr);
      assert.equal(invVoid.stdout.trim(), "null");
      assert.equal(JSON.parse(invVoid.stdout), null);
      const invFail = run(["invoke", "sample.fail", "{}"]);
      assert.equal(invFail.status, 1);
      assert.equal(invFail.stdout.includes("SECRET_CLI_BOOM"), false);
      assert.deepEqual(JSON.parse(invFail.stdout), { error: "Operation failed" });
    });
  },
);
