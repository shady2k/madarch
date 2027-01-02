import type { HostGrants } from "../packages/kernel/src/capabilities.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { CLI_PROCESS_TIMEOUT_MS, cliTest } from "./cli-timeout.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { operations, PublicOperationError } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";

type AccessChange = { readonly workspaceId?: string; readonly principalId?: string };
type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };

const echoToken: ServiceToken<OperationProvider> = { name: "echo.operations", version: "1.0.0" };
const reqToken: ServiceToken<OperationProvider> = { name: "missing.operations", version: "1.0.0" };

function makeHost(perms: string[] = ["echo.read"]) {
  const state = { ws: "ws-1", user: "alice", rev: "1", perms, ctrl: new AbortController() };
  const listeners = new Set<(change?: AccessChange) => void>();
  const subscribe = (l: (change?: AccessChange) => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  const current = () => ({
    principal: { id: state.user },
    workspaceId: state.ws,
    revision: state.rev,
    permissions: state.perms,
    signal: state.ctrl.signal,
  });
  const revoke = () => {
    state.perms = [];
    state.ctrl.abort(new Error("Revoked"));
    state.ctrl = new AbortController();
    for (const l of [...listeners]) l({ workspaceId: state.ws, principalId: state.user });
  };
  return { host: { current, subscribe }, revoke };
}

type LogListener = Parameters<ReturnType<typeof createKernel>["observability"]["logs"]["subscribe"]>[0];

const makeDiag = (getKernel: () => ReturnType<typeof createKernel>) => ({
  health: () => getKernel().health(),
  observability: {
    logger: (t: string, s: string) => getKernel().observability.logger(t, s),
    logs: {
      subscribe: (l: LogListener) => getKernel().observability.logs.subscribe(l),
    },
    metric: (name: string) => getKernel().observability.metric(name),
  },
});

function buildKernel(plugins: Plugin[], host: ReturnType<typeof makeHost>["host"], bindings: readonly Binding[]) {
  const grants: Record<string, HostGrants[string]> = {
    operations: { read: bindings.map((b) => b.token), provide: [operations] },
  };
  for (const p of plugins) {
    grants[p.manifest.id] = { read: [...p.manifest.requires], provide: [...p.manifest.provides] };
  }
  const kernel = createKernel({
    plugins: [
      ...plugins,
      createOperations({
        host,
        validator: {
          compile: () => (input) => {
            if (!input || typeof input !== "object" || !("text" in input) || typeof input.text !== "string") {
              throw new Error("Invalid text");
            }
          },
          assertInput: () => {},
        },
        providers: bindings,
      }),
    ],
    grants,
  });
  return kernel;
}

function echoPlugin(): Plugin {
  const provider: OperationProvider = {
    owner: "echo",
    prefix: "echo",
    operations: [
      {
        name: "echo.read",
        description: "Echo text",
        locales: { en: { title: "Echo text" }, ru: { title: "Эхо текста" } },
        permission: "echo.read",
        mode: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["text"],
          properties: { text: { type: "string" } },
        },
        handler: async (input) => Promise.resolve({ echoed: (input as { text: string }).text }),
      },
    ],
  };
  return {
    manifest: { version: "0.1.0", id: "echo", requires: [], provides: [echoToken] },
    setup: (ctx) => void ctx.provide(echoToken, provider),
  };
}

void test("empty registry and CLI are ready without graph or db and log diagnostics", async () => {
  const h = makeHost([]);
  const kernel = buildKernel([], h.host, []);
  const logs: Parameters<LogListener>[0][] = [];
  kernel.observability.logs.subscribe((entry) => {
    logs.push(entry);
  });
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const run = (args: string[]) => runCli(args, { ...makeDiag(() => kernel), operations: ops });
    const st = await run(["--json"]);
    assert.equal(st.exitCode, 0);
    assert.deepEqual(st.output, {
      ok: true,
      data: { live: true, ready: true, metrics: { "activation.cleanup_failure": 0 } },
    });
    assert.deepEqual(await run(["list", "--json"]), { exitCode: 0, output: { ok: true, data: { operations: [] } } });
    assert.equal((await run(["describe", "graph.read"])).exitCode, 1);
    assert.equal((await run(["invoke", "graph.read", "{}"])).exitCode, 1);
    assert.equal((await run(["unknown"])).exitCode, 1);
    assert.equal((await run(["status", "extra"])).exitCode, 1);
    assert.equal((await run(["--help"])).exitCode, 0);
  });
  const statusLog = logs.find((entry) => entry.message === "cli.status");
  assert.ok(statusLog);
  assert.equal(statusLog.fields.ready, true);
  await kernel.stop();
});

void test("diagnostics stay usable when a mandatory service is missing", async () => {
  const h = makeHost();
  const kernel = buildKernel([], h.host, [{ token: reqToken, owner: "req", prefix: "req" }]);
  await kernel.start();
  assert.deepEqual(kernel.health(), { live: true, ready: false });
  const diag = { health: () => kernel.health(), observability: kernel.observability };
  const st = await runCli(["status", "--json"], diag);
  assert.equal(st.exitCode, 0);
  assert.deepEqual(st.output, {
    ok: true,
    data: { live: true, ready: false, metrics: { "activation.cleanup_failure": 0 } },
  });
  assert.equal((await runCli(["--help"], diag)).exitCode, 0);
  assert.equal((await runCli(["list"], diag)).exitCode, 1);
  assert.equal((await runCli(["describe", "echo.read"], diag)).exitCode, 1);
  assert.equal((await runCli(["invoke", "echo.read", "{}"], diag)).exitCode, 1);
  await kernel.stop();
});

void test("CLI runs arbitrary provider strictly through operations and handles errors", async () => {
  const h = makeHost(["echo.read"]);
  const kernel = buildKernel([echoPlugin()], h.host, [{ token: echoToken, owner: "echo", prefix: "echo" }]);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    const run = (args: string[]) => runCli(args, { ...makeDiag(() => kernel), operations: ops });
    assert.deepEqual(
      await run(["list", "--type", "echo", "--mode", "read", "--query", "text", "--limit", "1", "--json"]),
      {
        exitCode: 0,
        output: { ok: true, data: { operations: ["echo.read"] } },
      },
    );
    assert.deepEqual(await run(["describe", "echo.read", "--json"]), {
      exitCode: 0,
      output: {
        ok: true,
        data: {
          name: "echo.read",
          owner: "echo",
          description: "Echo text",
          locales: { en: { title: "Echo text" }, ru: { title: "Эхо текста" } },
          mode: "read",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["text"],
            properties: { text: { type: "string" } },
          },
          inputFields: { required: ["text"], optional: [], allowed: ["text"] },
        },
      },
    });
    assert.deepEqual(await run(["invoke", "echo.read", '{"text":"hi"}', "--json"]), {
      exitCode: 0,
      output: { ok: true, data: { echoed: "hi" } },
    });
    assert.equal((await run(["invoke", "echo.read", "{bad", "--json"])).exitCode, 1);
    h.revoke();
    assert.deepEqual(await run(["list", "--json"]), { exitCode: 0, output: { ok: true, data: { operations: [] } } });
    assert.equal((await run(["invoke", "echo.read", '{"text":"hi"}', "--json"])).exitCode, 1);
  });
  await kernel.stop();
});

void test("help works before touching kernel or operations in ready and unready modes", async () => {
  const no = () => {
    throw new Error("must not run");
  };
  const boom = { health: no, observability: { logger: no, logs: { subscribe: no }, metric: no } };
  const top = await runCli(["--help"], boom);
  assert.equal(top.exitCode, 0);
  assert.match(String(top.output), /madarch types --query FR/);
  const sub = await runCli(["invoke", "--help"], boom);
  assert.equal(sub.exitCode, 0);
  assert.match(String(sub.output), /json/i);
});

function runClientProcess(args: string[]) {
  const env = { ...process.env, MADARCH_PG_URL: "not-used-by-client", MADARCH_GRAPH: "memory" };
  return spawnSync("bun", ["apps/madarch/src/main.ts", ...args], {
    encoding: "utf8",
    env,
    timeout: CLI_PROCESS_TIMEOUT_MS,
  });
}

cliTest("entrypoint explains how to connect without starting a second kernel", () => {
  const help = runClientProcess(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  const commands = help.stdout.split("Commands:\n")[1]?.split("\n\n")[0];
  assert.deepEqual(
    commands
      ?.split("\n")
      .flatMap((line) => /^ {2}(\S+)/.exec(line)?.[1]?.split("|")[0] ?? [])
      .sort(),
    [
      "connect",
      "connect-mcp",
      "impact",
      "ls",
      "mcp",
      "neighbors",
      "search",
      "show",
      "status",
      "text",
      "types",
      "write",
    ],
  );
  assert.match(help.stdout, /search\|grep/);
  assert.match(help.stdout, /text\|cat/);
  assert.doesNotMatch(help.stdout, /graph\.|apply-evidence/);
});

cliTest("offline status reports readable text by default and envelope with --json", () => {
  const statusText = runClientProcess(["status", "--api-url", "http://127.0.0.1:1"]);
  assert.equal(statusText.status, 1);
  assert.equal(statusText.stdout, "");
  assert.match(statusText.stderr, /origin\thttp:\/\/127\.0\.0\.1:1/);
  assert.match(statusText.stderr, /live\tfalse/);
  assert.doesNotMatch(statusText.stderr, /[{}]/);

  const statusJson = runClientProcess(["status", "--api-url", "http://127.0.0.1:1", "--json"]);
  assert.equal(statusJson.status, 1);
  const version = runClientProcess(["--version"]);
  assert.equal(version.status, 0, version.stderr);
  assert.deepEqual(JSON.parse(statusJson.stdout), {
    ok: false,
    error: {
      code: "not_live",
      message: "Server is not live.",
      field: "/",
      reason: "Server is not live.",
      nextAction: "Check the server URL or start a local server with madarch serve.",
      details: {
        origin: "http://127.0.0.1:1",
        version: version.stdout.trim(),
        serverBuildSha: null,
        live: false,
        ready: false,
        workspaceId: null,
        authorization: "not_connected",
        nextAction: "Check the server URL or start a local server with madarch serve.",
      },
    },
  });
});

void test("CLI returns structured validation issues and fixes", async () => {
  const issues = [
    {
      path: "$.requestId",
      code: "required",
      message: 'missing required field "requestId"',
      fix: 'add the required field "requestId"',
    },
  ] as const;
  const error = new PublicOperationError("validation", 'Invalid input: missing required field "requestId"', issues);
  const result = await runCli(["invoke", "use-case.create", "{}", "--json"], {
    operations: { list: () => ["use-case.create"], describe: () => undefined, invoke: () => Promise.reject(error) },
  });
  assert.equal(result.exitCode, 1);
  const output = result.output as {
    ok: false;
    error: { code: string; message: string; problems: readonly { field: string; nextAction: string }[] };
  };
  assert.equal(output.ok, false);
  assert.equal(output.error.code, "validation");
  assert.equal(output.error.message, 'Invalid input: missing required field "requestId"');
  const first = output.error.problems[0];
  assert.ok(first);
  assert.equal(first.field, "$.requestId");
  assert.equal(first.nextAction, 'add the required field "requestId"');
});
