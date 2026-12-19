import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import type { Graph } from "../packages/contracts/graph/src/index.ts";
import { createOperations } from "../plugins/operations/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/graph-operations/src/index.ts";
import { cli, createCli, runCli } from "../plugins/cli/src/index.ts";

type AccessChange = { readonly workspaceId?: string; readonly principalId?: string };
type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };

const echoToken: ServiceToken<OperationProvider> = { name: "echo.operations.v1" };
const reqToken: ServiceToken<OperationProvider> = { name: "missing.operations.v1" };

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
    opaque: {},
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

const makeDiag = (getKernel: () => ReturnType<typeof createKernel>) => ({
  health: () => getKernel().health(),
  observability: {
    logger: (t: string, s: string) => getKernel().observability.logger(t, s),
    logs: {
      subscribe: (l: (e: { message: string; fields: Readonly<Record<string, unknown>> }) => void) =>
        getKernel().observability.logs.subscribe(l),
    },
    metric: (name: string) => getKernel().observability.metric(name),
  },
});

function buildKernel(plugins: Plugin[], host: ReturnType<typeof makeHost>["host"], bindings: readonly Binding[]) {
  const holder: { kernel?: ReturnType<typeof createKernel> } = {};
  const getKernel = () => {
    if (!holder.kernel) throw new Error("Missing kernel");
    return holder.kernel;
  };
  const grants: Record<string, { read?: string[]; provide?: string[] }> = {
    operations: { read: bindings.map((b) => b.token.name), provide: [operations.name] },
    cli: { read: [operations.name], provide: [cli.name] },
  };
  for (const p of plugins) {
    grants[p.manifest.id] = { read: [...p.manifest.requires], provide: [...p.manifest.provides] };
  }
  const kernel = createKernel({
    plugins: [...plugins, createOperations({ host, providers: bindings }), createCli(makeDiag(getKernel))],
    grants,
  });
  holder.kernel = kernel;
  return kernel;
}

const mapChange = (c?: AccessChange) =>
  c
    ? {
        ...(c.workspaceId !== undefined ? { graphId: c.workspaceId } : {}),
        ...(c.principalId !== undefined ? { subject: c.principalId } : {}),
      }
    : undefined;

function echoPlugin(): Plugin {
  const provider: OperationProvider = {
    owner: "echo",
    prefix: "echo",
    operations: [
      {
        name: "echo.read",
        description: "Echo text",
        permission: "echo.read",
        mode: "read",
        inputSchema: {
          parse(input: unknown) {
            const text = typeof input === "object" && input !== null ? (input as { text?: unknown }).text : undefined;
            if (typeof text !== "string") throw new Error("Invalid text");
            return { text };
          },
        },
        handler: async (input) => Promise.resolve({ echoed: (input as { text: string }).text }),
      },
    ],
  };
  return {
    manifest: { id: "echo", requires: [], provides: [echoToken.name] },
    setup: (ctx) => void ctx.provide(echoToken, provider),
  };
}

void test("empty registry and CLI are ready without graph or db and log diagnostics", async () => {
  const h = makeHost([]);
  const kernel = buildKernel([], h.host, []);
  const logs: Array<{ message: string; fields: Readonly<Record<string, unknown>> }> = [];
  kernel.observability.logs.subscribe((entry) => logs.push(entry));
  await kernel.start();
  await kernel.use(cli, async (svc) => {
    const st = await svc.run([]);
    assert.equal(st.exitCode, 0);
    assert.deepEqual(st.output, { live: true, ready: true, metrics: { "activation.cleanup_failure": 0 } });
    assert.deepEqual(await svc.run(["list"]), { exitCode: 0, output: [] });
    assert.equal((await svc.run(["describe", "graph.read"])).exitCode, 1);
    assert.equal((await svc.run(["invoke", "graph.read", "{}"])).exitCode, 1);
    assert.equal((await svc.run(["unknown"])).exitCode, 1);
    assert.equal((await svc.run(["status", "extra"])).exitCode, 1);
    assert.equal((await svc.run(["--help"])).exitCode, 0);
  });
  const first = logs[0];
  assert.ok(first);
  assert.equal(first.message, "cli.status");
  assert.equal(first.fields.ready, true);
  await kernel.stop();
});

void test("diagnostics stay usable when a mandatory service is missing", async () => {
  const h = makeHost();
  const kernel = buildKernel([], h.host, [{ token: reqToken, owner: "req", prefix: "req" }]);
  await kernel.start();
  assert.deepEqual(kernel.health(), { live: true, ready: false });
  const diag = { health: () => kernel.health(), observability: kernel.observability };
  const st = await runCli(["status"], diag);
  assert.equal(st.exitCode, 0);
  assert.deepEqual(st.output, { live: true, ready: false, metrics: { "activation.cleanup_failure": 0 } });
  assert.equal((await runCli(["--help"], diag)).exitCode, 0);
  assert.equal((await runCli(["list"], diag)).exitCode, 1);
  assert.equal((await runCli(["describe", "echo.read"], diag)).exitCode, 1);
  assert.equal((await runCli(["invoke", "echo.read", "{}"], diag)).exitCode, 1);
  await kernel.stop();
});

void test("CLI runs arbitrary provider strictly through operations.v1 and handles errors", async () => {
  const h = makeHost(["echo.read"]);
  const kernel = buildKernel([echoPlugin()], h.host, [{ token: echoToken, owner: "echo", prefix: "echo" }]);
  await kernel.start();
  await kernel.use(cli, async (svc) => {
    assert.deepEqual(await svc.run(["list"]), { exitCode: 0, output: ["echo.read"] });
    assert.deepEqual(await svc.run(["describe", "echo.read"]), {
      exitCode: 0,
      output: { name: "echo.read", owner: "echo", description: "Echo text" },
    });
    assert.deepEqual(await svc.run(["invoke", "echo.read", '{"text":"hi"}']), {
      exitCode: 0,
      output: { echoed: "hi" },
    });
    assert.equal((await svc.run(["invoke", "echo.read", "{bad"])).exitCode, 1);
    h.revoke();
    assert.deepEqual(await svc.run(["list"]), { exitCode: 0, output: [] });
    assert.equal((await svc.run(["invoke", "echo.read", '{"text":"hi"}'])).exitCode, 1);
  });
  const saved = await kernel.use(cli, (svc) => svc);
  await kernel.stop();
  assert.equal((await saved.run(["status"])).exitCode, 1);
});

void test("CLI has no direct graph.v1 or storage.v1 grant and uses graph-operations via operations.v1", async () => {
  const h = makeHost(["graph.read", "graph.apply"]);
  const backend: Graph = {
    apply: async () => Promise.resolve({ outcome: "committed" }),
    read: async () => Promise.resolve({ items: [{ id: "n1" }] }),
  };
  const gPlugin: Plugin = {
    manifest: { id: "graph", requires: [], provides: [graph.name] },
    setup: (ctx) => void ctx.provide(graph, backend),
  };
  const gp = createGraphOperations({
    resolveScope: (ctx) => ({ graphId: ctx.workspaceId, subject: ctx.principal.id, revision: ctx.revision }),
    onAccessChange: (listener) =>
      h.host.subscribe((c) => {
        listener(mapChange(c));
      }),
  });
  const cliPlugin = createCli({
    health: () => ({ live: true, ready: true }),
    observability: createKernel().observability,
  });
  assert.deepEqual(cliPlugin.manifest, { id: "cli", requires: [operations.name], provides: [cli.name] });
  const badKernel = buildKernel([gPlugin, gp], h.host, [
    { token: graphOperations, owner: "graph-operations", prefix: "graph" },
  ]);
  await badKernel.start();
  await badKernel.use(cli, async (svc) => {
    assert.deepEqual(await svc.run(["list"]), { exitCode: 0, output: ["graph.read", "graph.apply"] });
    assert.deepEqual(await svc.run(["invoke", "graph.read", "{}"]), { exitCode: 0, output: { items: [{ id: "n1" }] } });
  });
  await badKernel.stop();
  const rogue: Plugin = { manifest: { id: "cli", requires: ["graph.v1"], provides: [cli.name] }, setup: () => {} };
  const refused = createKernel({ plugins: [rogue], grants: { cli: { read: [operations.name], provide: [cli.name] } } });
  await assert.rejects(refused.start(), /Unauthorized read service: graph\.v1/);
});

void test("help works before touching kernel or operations in ready and unready modes", async () => {
  const no = () => {
    throw new Error("must not run");
  };
  const boom = { health: no, observability: { logger: no, logs: { subscribe: no }, metric: no } };
  const top = await runCli(["--help"], boom);
  assert.equal(top.exitCode, 0);
  assert.match(String(top.output), /list -> describe -> invoke[\s\S]*JSON/);
  const sub = await runCli(["invoke", "--help"], boom);
  assert.equal(sub.exitCode, 0);
  assert.match(String(sub.output), /json/i);
});

void test("apps/madarch entrypoint serves help, status, empty list, and missing describe", () => {
  const run = (args: string[]) => spawnSync("bun", ["apps/madarch/src/main.ts", ...args], { encoding: "utf8" });
  const help = run(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /list -> describe -> invoke/);
  assert.match(help.stdout, /JSON/);
  const st = run(["status"]);
  assert.equal(st.status, 0, st.stderr);
  assert.deepEqual(JSON.parse(st.stdout), { live: true, ready: true, metrics: { "activation.cleanup_failure": 0 } });
  assert.deepEqual(JSON.parse(run(["list"]).stdout), []);
  const desc = run(["describe", "graph.read"]);
  assert.equal(desc.status, 1);
  assert.deepEqual(JSON.parse(desc.stdout), { error: "Operation not found" });
});
