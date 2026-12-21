import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider, OperationSchema, OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Change = { readonly workspaceId?: string; readonly principalId?: string };
type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };
const tok: ServiceToken<OperationProvider> = { name: "echo.operations", version: "1.0.0" };
const bind: Binding = { token: tok, owner: "echo-provider", prefix: "echo" };
const deferred = () => {
  let resolve = () => {};
  return { promise: new Promise<void>((r) => (resolve = r)), resolve };
};
function makeHost(perms: string[] = ["echo.read", "echo.write"]) {
  const s = { ws: "ws-a", user: "alice", rev: "1", perms, ctrl: new AbortController() };
  const ls = new Set<(c?: Change) => void>();
  const subscribe = (l: (c?: Change) => void) => (ls.add(l), () => void ls.delete(l));
  const current = () => ({
    principal: { id: s.user },
    workspaceId: s.ws,
    revision: s.rev,
    permissions: s.perms,
    opaque: { tag: s.ws },
    signal: s.ctrl.signal,
  });
  const revoke = () => {
    s.perms = [];
    s.ctrl.abort(new Error("RAW_REVOKE"));
    s.ctrl = new AbortController();
    for (const l of [...ls]) l({ workspaceId: s.ws, principalId: s.user });
  };
  return { host: { current, subscribe }, revoke };
}
const textSchema = (gate?: ReturnType<typeof deferred>): OperationSchema => ({
  parse: (input: unknown) => {
    const check = () => {
      const t = typeof input === "object" && input !== null ? (input as { text?: unknown }).text : undefined;
      if (typeof t !== "string") throw new Error("RAW_SCHEMA_ERROR");
      return { text: t };
    };
    return gate ? gate.promise.then(check) : check();
  },
});
const spec = (name: string, handler: OperationSpec["handler"], description = `Run ${name}`): OperationSpec => ({
  name,
  description,
  permission: name,
  inputSchema: textSchema(),
  mode: name.endsWith(".write") ? "write" : "read",
  handler,
});
const prov = (ops: readonly OperationSpec[]): Plugin => ({
  manifest: { id: "echo-provider", requires: [], provides: [tok.name] },
  setup: (ctx) => void ctx.provide(tok, { owner: "echo-provider", prefix: "echo", operations: ops }),
});
function mkKernel(plugins: Plugin[], host: ReturnType<typeof makeHost>["host"], bindings: readonly Binding[]) {
  const grants: Record<string, { read?: string[]; provide?: string[] }> = {
    operations: { read: bindings.map((b) => b.token.name), provide: [operations.name] },
  };
  for (const b of bindings) grants[b.owner] = { provide: [b.token.name] };
  return createKernel({ plugins: [...plugins, createOperations({ host, providers: bindings })], grants });
}
const waitAbort =
  (entered: ReturnType<typeof deferred>): OperationSpec["handler"] =>
  (_i, ctx) =>
    new Promise((_res, rej) => {
      entered.resolve();
      ctx.signal.addEventListener("abort", () => {
        rej(new Error(ctx.signal.reason instanceof Error ? ctx.signal.reason.message : "aborted"));
      });
    });

async function waitPublished(k: ReturnType<typeof mkKernel>, want: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const desc = await k.use(operations, (ops) => ops.describe("echo.read")?.description).catch(() => undefined);
    if (desc === want) return;
    await Promise.resolve();
  }
  throw new Error(`Timed out waiting for ${want}`);
}
void test("replace aborts signal-waiting in-flight call inside kernel.use without hanging", async () => {
  const [h, entered] = [makeHost(), deferred()];
  const k = mkKernel([prov([spec("echo.read", waitAbort(entered))])], h.host, [bind]);
  await k.start();
  const inFlight = k.use(operations, (ops) => ops.invoke("echo.read", { text: "a" }));
  await entered.promise;
  const replacing = k.replace(prov([spec("echo.read", async () => Promise.resolve("v2"))]));
  await assert.rejects(inFlight, /^Error: Operations registry stopped$/);
  await replacing;
  assert.equal(await k.use(operations, (ops) => ops.invoke("echo.read", { text: "b" })), "v2");
  await k.stop();
});
void test("replace preserves call on candidate failure and rejects stale non-abortable result", async () => {
  const [h, e1, r1, e2, r2] = [makeHost(), deferred(), deferred(), deferred(), deferred()];
  const v1 = prov([spec("echo.read", async () => (e1.resolve(), await r1.promise, "v1"))]);
  const v1b = prov([spec("echo.read", async () => (e2.resolve(), await r2.promise, "v1b"))]);
  const badSetup: Plugin = {
    manifest: { id: "echo-provider", requires: [], provides: [tok.name] },
    setup: () => {
      throw new Error("boom");
    },
  };
  const k = mkKernel([v1], h.host, [bind]);
  await k.start();
  const kept = k.use(operations, (ops) => ops.invoke("echo.read", { text: "a" }));
  await e1.promise;
  await assert.rejects(k.replace(prov([spec("other.op", async () => Promise.resolve("bad"))])));
  await assert.rejects(k.replace(badSetup));
  r1.resolve();
  assert.equal(await kept, "v1");
  await k.replace(v1b);
  const stale = k.use(operations, (ops) => ops.invoke("echo.read", { text: "b" }));
  await e2.promise;
  const replacing = k.replace(prov([spec("echo.read", async () => Promise.resolve("v2"), "v2")]));
  await waitPublished(k, "v2");
  r2.resolve();
  await assert.rejects(stale, /^Error: Operations registry stopped$/);
  await replacing;
  assert.equal(await k.use(operations, (ops) => ops.invoke("echo.read", { text: "c" })), "v2");
  await k.stop();
});
void test("missing and invisible ops share error and revoked/valid failures hide provider text", async () => {
  const [h, entered, resume] = [makeHost(["echo.read"]), deferred(), deferred()];
  const handler: OperationSpec["handler"] = async (input) => {
    if ((input as { text: string }).text === "revoke") {
      entered.resolve();
      await resume.promise;
    }
    throw new Error("SECRET_PROVIDER_TEXT");
  };
  const p = prov([spec("echo.read", handler), spec("echo.write", async () => Promise.resolve("no"))]);
  const k = mkKernel([p], h.host, [bind]);
  await k.start();
  await k.use(operations, async (ops) => {
    assert.deepEqual(ops.list(), ["echo.read"]);
    assert.equal(ops.describe("echo.write"), undefined);
    assert.equal(ops.describe("echo.missing"), undefined);
    await assert.rejects(ops.invoke("echo.write", { text: "x" }), /^Error: Operation not found$/);
    await assert.rejects(ops.invoke("echo.missing", { text: "x" }), /^Error: Operation not found$/);
    await assert.rejects(ops.invoke("echo.read", { text: "stay" }), /^Error: Operation failed$/);
    const revokedCall = ops.invoke("echo.read", { text: "revoke" });
    await entered.promise;
    h.revoke();
    resume.resolve();
    await assert.rejects(revokedCall, /^Error: Operation not found$/);
  });
  await k.stop();
});
void test("registry is independent of plugin order and requires selected providers", async () => {
  const h = makeHost();
  const p = prov([spec("echo.read", async () => Promise.resolve("ok"))]);
  const opsPlugin = createOperations({ host: h.host, providers: [bind] });
  assert.deepEqual(opsPlugin.manifest.requires, [tok.name]);
  assert.equal(opsPlugin.manifest.optional, undefined);
  const grants = {
    operations: { read: [tok.name], provide: [operations.name] },
    "echo-provider": { provide: [tok.name] },
  };
  for (const plugins of [
    [p, createOperations({ host: h.host, providers: [bind] })],
    [createOperations({ host: h.host, providers: [bind] }), p],
  ]) {
    const k = createKernel({ plugins, grants });
    await k.start();
    assert.deepEqual(await k.use(operations, (ops) => ops.list()), ["echo.read"]);
    await k.stop();
  }
  const missing = createKernel({ plugins: [opsPlugin], grants });
  await missing.start();
  assert.deepEqual(missing.health(), { live: true, ready: false });
  await missing.stop();
});
void test("async parser completes before handler and mutations do not alter active generation", async () => {
  const h = makeHost();
  let calls = 0;
  const example = { nested: { text: "seed" } };
  const schema = textSchema();
  const mSchema: OperationSchema = { parse: async (input) => (await Promise.resolve(), schema.parse(input)) };
  const mSpec: OperationSpec = {
    ...spec("echo.read", async (i) => (calls++, Promise.resolve({ seen: i, isPromise: i instanceof Promise }))),
    inputSchema: mSchema,
    inputDescription: "JSON object with string text",
    inputExample: example,
  };
  const opsArr: OperationSpec[] = [mSpec];
  const p: Plugin = {
    manifest: { id: "echo-provider", requires: [], provides: [tok.name] },
    setup: (ctx) => void ctx.provide(tok, { owner: "echo-provider", prefix: "echo", operations: opsArr }),
  };
  const k = mkKernel([p], h.host, [bind]);
  await k.start();
  mSchema.parse = () => ({ text: "bypassed" });
  (mSpec as { permission: string }).permission = "other.perm";
  (mSpec as { handler: OperationSpec["handler"] }).handler = async () => Promise.resolve("tampered");
  example.nested.text = "tampered";
  opsArr.push(spec("echo.extra", async () => Promise.resolve("extra")));
  await k.use(operations, async (ops) => {
    assert.deepEqual(ops.list(), ["echo.read"]);
    assert.deepEqual(ops.describe("echo.read")?.inputExample, { nested: { text: "seed" } });
    assert.equal(Object.isFrozen(ops.describe("echo.read")?.inputExample), true);
    await assert.rejects(ops.invoke("echo.read", { text: 123 }), /^Error: Invalid input$/);
    assert.equal(calls, 0);
    assert.deepEqual(await ops.invoke("echo.read", { text: "hi" }), { seen: { text: "hi" }, isPromise: false });
    assert.equal(calls, 1);
  });
  await k.stop();
});
void test("hanging async parser aborts on revoke and invalid descriptor metadata fails build", async () => {
  const [h, gate] = [makeHost(), deferred()];
  let calls = 0;
  const s: OperationSpec = {
    ...spec("echo.read", async () => (calls++, Promise.resolve("ok"))),
    inputSchema: textSchema(gate),
  };
  const k = mkKernel([prov([s])], h.host, [bind]);
  await k.start();
  await k.use(operations, async (ops) => {
    const pending = ops.invoke("echo.read", { text: "ok" });
    h.revoke();
    await assert.rejects(pending, /^Error: Operation not found$/);
    gate.resolve();
  });
  assert.equal(calls, 0);
  await k.stop();
  for (const bad of [
    { ...spec("echo.read", async () => Promise.resolve("ok")), inputDescription: "   " },
    { ...spec("echo.read", async () => Promise.resolve("ok")), inputExample: { fn: () => 1 } },
  ]) {
    const bk = mkKernel([prov([bad])], h.host, [bind]);
    await assert.rejects(bk.start());
    await bk.stop();
  }
});
