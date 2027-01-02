import { echoRead, echoText, echoTextSchema as textSchema, echoWrite } from "../test-support/echo-operations.ts";
import { z } from "zod";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { defineOperation, operations } from "../packages/contracts/operations/src/index.ts";
import type {
  OperationContext as Ctx,
  OperationProvider,
  OperationSchema as S,
  OperationSpec,
} from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Change = { readonly workspaceId?: string; readonly principalId?: string };
type Binding = { readonly token: ServiceToken<OperationProvider>; readonly owner: string; readonly prefix: string };

const echoToken: ServiceToken<OperationProvider> = { name: "echo.operations", version: "1.0.0" };
const auxToken: ServiceToken<OperationProvider> = { name: "aux.operations", version: "1.0.0" };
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

const objectSchema = z.object({ type: z.literal("object") });
const testValidator: NonNullable<Parameters<typeof createOperations>[0]["validator"]> = {
  compile: (schema) => (input) => {
    if (!objectSchema.safeParse(schema).success) throw new Error("Invalid schema");
    if (!echoText.safeParse(input).success) throw new Error("Invalid text");
  },
  assertInput: () => {},
};

function provPlugin(token: ServiceToken<OperationProvider>, id: string, provider: OperationProvider): Plugin {
  return {
    manifest: { version: "0.1.0", id, requires: [], provides: [token] },
    setup: (ctx) => {
      ctx.provide(token, provider);
    },
  };
}
function spec(name: string, handler: OperationSpec["handler"] = noop, schema: S = textSchema): OperationSpec {
  const mode = name === echoWrite.name ? ("write" as const) : ("read" as const);
  return {
    name,
    description: `Run ${name}`,
    locales: { en: { title: `Run ${name}` }, ru: { title: `Запуск ${name}` } },
    permission: name,
    inputSchema: schema,
    mode,
    handler,
  };
}
function echoPlugin(handler: OperationSpec["handler"], schema: S = textSchema): Plugin {
  return provPlugin(echoToken, "echo-provider", {
    owner: "echo-provider",
    prefix: "echo",
    operations: [spec("echo.read", handler, schema), spec("echo.write", handler, schema)],
  });
}
function makeKernel(plugins: Plugin[], host: ReturnType<typeof makeHost>["host"], bindings: readonly Binding[]) {
  const grants: Record<string, { read?: Plugin["manifest"]["provides"]; provide?: Plugin["manifest"]["provides"] }> = {
    operations: { read: bindings.map((b) => b.token), provide: [operations] },
  };
  for (const b of bindings) grants[b.owner] = { provide: [b.token] };
  return createKernel({
    plugins: [...plugins, createOperations({ host, validator: testValidator, providers: bindings })],
    grants,
  });
}

const typedEcho = defineOperation<{ text: string }, { length: number }>("echo.read", (raw) => {
  if (typeof raw !== "object" || raw === null || !("length" in raw) || typeof raw.length !== "number") {
    throw new Error("Invalid echo result");
  }
  return { length: raw.length };
});

void test("typed custom operations use the registered handler and preserve permission checks", async () => {
  const provider = provPlugin(echoToken, echoBinding.owner, {
    owner: echoBinding.owner,
    prefix: echoBinding.prefix,
    operations: [
      typedEcho.implement({
        description: "Count characters",
        locales: { en: { title: "Count characters" }, ru: { title: "Посчитать символы" } },
        permission: "echo.read",
        inputSchema: textSchema,
        parseInput(raw) {
          if (typeof raw !== "object" || raw === null || !("text" in raw) || typeof raw.text !== "string") {
            throw new Error("Invalid echo input");
          }
          return { text: raw.text };
        },
        handler({ text }) {
          return Promise.resolve({ length: text.length });
        },
      }),
    ],
  });
  const host = makeHost();
  const kernel = makeKernel([provider], host.host, [echoBinding]);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      assert.deepEqual(await typedEcho.call(ops, { text: "hello" }), { length: 5 });
      host.setPerms([]);
      await assert.rejects(typedEcho.call(ops, { text: "hello" }));
    });
    await assert.rejects(
      typedEcho.call({ invoke: () => Promise.resolve({ length: "wrong" }) }, { text: "hello" }),
      /Invalid echo result/,
    );
  } finally {
    await kernel.stop();
  }
});

void test("empty registry is ready without graph or db and exposes only client API", async () => {
  const h = makeHost();
  const kernel = makeKernel([], h.host, []);
  await kernel.start();
  assert.deepEqual(kernel.health(), { live: true, ready: true });
  await kernel.use(operations, async (ops) => {
    assert.deepEqual(Object.keys(ops).sort(), [
      "auditDenied",
      "describe",
      "describeAll",
      "forClient",
      "forWeb",
      "invoke",
      "list",
    ]);
    const client = ops.forClient?.({
      principalId: "cli",
      grantId: "grant-1",
      workspaceId: "workspace",
      revision: "1",
      actions: ["read"],
      types: ["*"],
      live: () => true,
    });
    assert.ok(client);
    assert.deepEqual(Object.keys(client).sort(), ["auditDenied", "describe", "describeAll", "invoke", "list"]);
    assert.throws(() => {
      Object.assign(ops, { extra: 1 });
    }, TypeError);
    assert.deepEqual(ops.list(), []);
    assert.deepEqual(ops.describeAll?.(), []);
    assert.equal(ops.describe("graph.read"), undefined);
    for (const name of ["graph.read", "graph", "storage"]) {
      const missing = defineOperation<Record<string, never>, never>(name, (raw) => z.never().parse(raw));
      await assert.rejects(missing.call(ops, {}), /Operation not found/);
    }
  });
  await kernel.stop();
});

void test("arbitrary provider uses host context, validates input, and shares visibility", async () => {
  const h = makeHost();
  const seen: Ctx[] = [];
  const p = echoPlugin(
    async (i, c) => (
      seen.push(c),
      Promise.resolve({ text: echoText.parse(i).text, ws: c.workspaceId, opaque: c.opaque })
    ),
  );
  const kernel = makeKernel([p], h.host, [echoBinding]);
  await kernel.start();
  await kernel.use(operations, async (ops) => {
    assert.deepEqual(ops.list(), ["echo.read", "echo.write"]);
    const desc = ops.describe("echo.read");
    assert.deepEqual(desc, {
      name: "echo.read",
      owner: "echo-provider",
      description: "Run echo.read",
      mode: "read",
      inputSchema: textSchema,
      locales: { en: { title: "Run echo.read" }, ru: { title: "Запуск echo.read" } },
      inputFields: { required: ["text"], optional: [], allowed: ["text"] },
    });
    assert.equal(Object.isFrozen(desc), true);
    await assert.rejects(ops.invoke(echoRead.name, { text: 42 }));
    assert.equal(seen.length, 0);
    assert.deepEqual(await echoRead.call(ops, { text: "hi" }), {
      text: "hi",
      ws: "ws-a",
      opaque: { tag: "ws-a" },
    });
    h.setPerms(["echo.read"]);
    assert.deepEqual(ops.list(), ["echo.read"]);
    assert.equal(ops.describe("echo.write"), undefined);
    await assert.rejects(echoWrite.call(ops, { text: "no" }));
  });
  await kernel.stop();
});

type EchoResult = z.infer<ReturnType<typeof z.json>> | undefined;

async function runCase(
  op: typeof echoRead | typeof echoWrite,
  ret: EchoResult,
  target: [string, string] | null,
  want: EchoResult,
  reject = false,
) {
  const h = makeHost();
  const entered = deferred();
  const resume = deferred();
  const p = echoPlugin(async () => {
    entered.release();
    await resume.promise;
    return ret;
  });
  const k = makeKernel([p], h.host, [echoBinding]);
  await k.start();
  await k.use(operations, async (ops) => {
    const running = op.call(ops, { text: "a" });
    await entered.promise;
    if (target) h.revoke(target[0], target[1]);
    resume.release();
    if (reject) await assert.rejects(running);
    else assert.deepEqual(await running, want);
  });
  await k.stop();
}

void test("post-invoke checks access and handles explicit write outcomes", async () => {
  await runCase(echoRead, "secret", ["ws-a", "alice"], undefined, true);
  await runCase(echoRead, { outcome: "committed", value: "secret" }, ["ws-a", "alice"], undefined, true);
  await runCase(echoRead, "secret", ["ws-b", "bob"], "secret");
  await runCase(echoWrite, undefined, ["ws-a", "alice"], undefined, true);
  await runCase(echoWrite, { outcome: "committed", value: "secret" }, ["ws-a", "alice"], { outcome: "committed" });
  await runCase(echoWrite, { outcome: "committed", value: "ok" }, null, { outcome: "committed", value: "ok" });
  await runCase(echoWrite, { outcome: "rolled_back", detail: "x" }, ["ws-a", "alice"], { outcome: "rolled_back" });
  await runCase(echoWrite, { outcome: "unknown", detail: "x" }, ["ws-a", "alice"], { outcome: "unknown" });
});

void test("revoke during validate callback prevents handler from starting", async () => {
  const h = makeHost();
  let started = false;
  const revokingOp: OperationSpec = {
    ...spec("echo.read", async () => ((started = true), Promise.resolve("nope"))),
    validate: () => (h.revoke("ws-a", "alice"), true),
  };
  const k = makeKernel(
    [provPlugin(echoToken, "echo-provider", { owner: "echo-provider", prefix: "echo", operations: [revokingOp] })],
    h.host,
    [echoBinding],
  );
  await k.start();
  await k.use(operations, async (ops) => {
    await assert.rejects(echoRead.call(ops, { text: "a" }));
  });
  assert.equal(started, false);
  await k.stop();
});

void test("build validation rejects duplicates, foreign prefix, owner mismatch, and bad schema", async () => {
  const h = makeHost();
  assert.throws(() => createOperations({ host: h.host, providers: [echoBinding, auxBinding] }));
  const badSchema: S = { ...textSchema };
  Object.defineProperty(badSchema, "parse", {
    enumerable: true,
    value: (input: z.infer<typeof echoText>) => echoText.parse(input),
  });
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

void test("required provider replacement is refused and stop cancels the retained registry", async () => {
  const h = makeHost();
  const kernel = makeKernel([echoPlugin(async () => Promise.resolve("v1"))], h.host, [echoBinding]);
  await kernel.start();
  const oldRef = await kernel.use(operations, (ops) => ops);
  await assert.rejects(kernel.replace(echoPlugin(async () => Promise.resolve("v2"))), /required consumer operations/);
  assert.equal(await echoRead.call(oldRef, { text: "keep" }), "v1");
  assert.equal(h.listeners.size, 0);
  await kernel.stop();
  assert.throws(() => oldRef.list());
  assert.throws(() => oldRef.describe("echo.read"));
  await assert.rejects(echoRead.call(oldRef, { text: "stopped" }));
});
