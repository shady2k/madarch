import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationContext, OperationProvider, OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

interface Change {
  readonly workspaceId?: string;
  readonly principalId?: string;
}
interface Binding {
  readonly token: ServiceToken<OperationProvider>;
  readonly owner: string;
  readonly prefix: string;
}

const echoToken: ServiceToken<OperationProvider> = { name: "echo.operations.v1" };
const auxToken: ServiceToken<OperationProvider> = { name: "aux.operations.v1" };
const echoBinding: Binding = { token: echoToken, owner: "echo-provider", prefix: "echo" };
const auxBinding: Binding = { token: auxToken, owner: "aux-provider", prefix: "echo" };
const noop: OperationSpec["handler"] = async () => Promise.resolve("ok");

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function makeHost() {
  const s = { ws: "ws-a", user: "alice", rev: "1", perms: ["echo.read", "echo.write"], ctrl: new AbortController() };
  const listeners = new Set<(c?: Change) => void>();
  const notify = (c?: Change) => {
    for (const l of [...listeners]) l(c);
  };
  const subscribe = (l: (c?: Change) => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  const current = () => ({
    principal: { id: s.user },
    workspaceId: s.ws,
    revision: s.rev,
    permissions: s.perms,
    opaque: { tag: s.ws },
    signal: s.ctrl.signal,
  });
  const setPerms = (next: string[]) => {
    s.perms = next;
    s.rev = `${s.rev}.1`;
    notify({ workspaceId: s.ws, principalId: s.user });
  };
  const revoke = (ws: string, user: string) => {
    if (ws === s.ws && user === s.user) {
      s.perms = [];
      s.ctrl.abort(new Error("Revoked"));
      s.ctrl = new AbortController();
    }
    notify({ workspaceId: ws, principalId: user });
  };
  return { host: { current, subscribe }, listeners, setPerms, revoke };
}

const textSchema = {
  parse(input: unknown) {
    if (!input || typeof input !== "object" || typeof (input as { text?: unknown }).text !== "string") {
      throw new Error("Invalid text");
    }
    return { text: (input as { text: string }).text };
  },
};

function provPlugin(token: ServiceToken<OperationProvider>, id: string, provider: OperationProvider): Plugin {
  return {
    manifest: { id, requires: [], provides: [token.name] },
    setup: (ctx) => {
      ctx.provide(token, provider);
    },
  };
}
function spec(name: string, handler: OperationSpec["handler"] = noop, schema = textSchema): OperationSpec {
  return { name, description: `Run ${name}`, permission: name, inputSchema: schema, handler };
}
function echoPlugin(handler: OperationSpec["handler"]): Plugin {
  return provPlugin(echoToken, "echo-provider", {
    owner: "echo-provider",
    prefix: "echo",
    operations: [spec("echo.read", handler), spec("echo.write", handler)],
  });
}
function makeKernel(plugins: Plugin[], host: ReturnType<typeof makeHost>["host"], bindings: readonly Binding[]) {
  const grants: Record<string, { read?: string[]; provide?: string[] }> = {
    operations: { read: bindings.map((b) => b.token.name), provide: [operations.name] },
  };
  for (const b of bindings) grants[b.owner] = { provide: [b.token.name] };
  return createKernel({ plugins: [...plugins, createOperations({ host, providers: bindings })], grants });
}

void test("empty registry is ready without graph or db and exposes only client API", async () => {
  const h = makeHost();
  const kernel = makeKernel([], h.host, []);
  await kernel.start();
  assert.deepEqual(kernel.health(), { live: true, ready: true });
  await kernel.use(operations, async (ops) => {
    assert.deepEqual(Object.keys(ops).sort(), ["describe", "invoke", "list"]);
    assert.equal(Object.isFrozen(ops), true);
    assert.deepEqual(ops.list(), []);
    assert.equal(ops.describe("graph.read"), undefined);
    await assert.rejects(ops.invoke("graph.read", {}));
    await assert.rejects(ops.invoke("graph.v1", {}));
    await assert.rejects(ops.invoke("storage.v1", {}));
  });
  await kernel.stop();
});

void test("arbitrary provider uses host context, validates input, and shares visibility", async () => {
  const h = makeHost();
  const seen: OperationContext[] = [];
  const p = echoPlugin(async (input, ctx) => {
    seen.push(ctx);
    return Promise.resolve({ text: (input as { text: string }).text, ws: ctx.workspaceId, opaque: ctx.opaque });
  });
  const kernel = makeKernel([p], h.host, [echoBinding]);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    assert.deepEqual(ops.list(), ["echo.read", "echo.write"]);
    const desc = ops.describe("echo.read");
    assert.deepEqual(desc, { name: "echo.read", owner: "echo-provider", description: "Run echo.read" });
    assert.equal(Object.isFrozen(desc), true);
    await assert.rejects(ops.invoke("echo.read", { text: 42 }));
    assert.equal(seen.length, 0);
    assert.deepEqual(await ops.invoke("echo.read", { text: "hi" }), {
      text: "hi",
      ws: "ws-a",
      opaque: { tag: "ws-a" },
    });
    h.setPerms(["echo.read"]);
    assert.deepEqual(ops.list(), ["echo.read"]);
    assert.equal(ops.describe("echo.write"), undefined);
    await assert.rejects(ops.invoke("echo.write", { text: "no" }));
  });
  await kernel.stop();
});

async function runRevokeCase(targetWs: string, targetUser: string, expectOk: boolean) {
  const h = makeHost();
  const entered = deferred();
  const resume = deferred();
  const k = makeKernel(
    [
      echoPlugin(async () => {
        entered.release();
        await resume.promise;
        return "secret";
      }),
    ],
    h.host,
    [echoBinding],
  );
  await k.start();
  await k.use(operations, async (ops) => {
    const running = ops.invoke("echo.read", { text: "a" });
    await entered.promise;
    h.revoke(targetWs, targetUser);
    resume.release();
    if (expectOk) assert.equal(await running, "secret");
    else await assert.rejects(running);
  });
  await k.stop();
}

void test("post-invoke check blocks secret on revoke and spares other workspace", async () => {
  await runRevokeCase("ws-a", "alice", false);
  await runRevokeCase("ws-b", "bob", true);
});

void test("build validation rejects duplicates, foreign prefix, owner mismatch, and bad schema", async () => {
  const h = makeHost();
  assert.throws(() => createOperations({ host: h.host, providers: [echoBinding, auxBinding] }));
  const badSchema = {} as typeof textSchema;
  const badProviders: OperationProvider[] = [
    { owner: "echo-provider", prefix: "echo", operations: [spec("echo.read"), spec("echo.read")] },
    { owner: "echo-provider", prefix: "echo", operations: [spec("graph.read")] },
    { owner: "other", prefix: "echo", operations: [] },
    { owner: "echo-provider", prefix: "echo", operations: [spec("echo.bad", noop, badSchema)] },
  ];
  for (const prov of badProviders) {
    const k = makeKernel([provPlugin(echoToken, "echo-provider", prov)], h.host, [echoBinding]);
    await assert.rejects(k.start());
    await k.stop();
  }
});

void test("replace swaps validly, keeps old generation on failure, and stop cancels retained ref", async () => {
  const h = makeHost();
  const kernel = makeKernel([echoPlugin(async () => Promise.resolve("v1"))], h.host, [echoBinding]);
  await kernel.start();
  const oldRef = await kernel.use(operations, (ops) => ops);
  const bad = provPlugin(echoToken, "echo-provider", {
    owner: "echo-provider",
    prefix: "echo",
    operations: [spec("other.op")],
  });
  await assert.rejects(kernel.replace(bad));
  assert.equal(await oldRef.invoke("echo.read", { text: "keep" }), "v1");
  await kernel.replace(echoPlugin(async () => Promise.resolve("v2")));
  assert.throws(() => oldRef.list());
  assert.throws(() => oldRef.describe("echo.read"));
  await assert.rejects(oldRef.invoke("echo.read", { text: "old" }));
  assert.equal(await kernel.use(operations, (ops) => ops.invoke("echo.read", { text: "new" })), "v2");
  const curRef = await kernel.use(operations, (ops) => ops);
  assert.equal(h.listeners.size, 0);
  await kernel.stop();
  assert.throws(() => curRef.list());
  await assert.rejects(curRef.invoke("echo.read", { text: "stopped" }));
});
