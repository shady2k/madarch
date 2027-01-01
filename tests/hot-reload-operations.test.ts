import { z } from "zod";
import assert from "node:assert/strict";
import { test } from "node:test";
import { defineOperation, operations, type OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { uiPlugin, type UiToken } from "../packages/contracts/ui/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";

const sampleRead = defineOperation<string | null, string>("sample.read", (raw) => z.string().parse(raw));

const testValidator: NonNullable<Parameters<typeof createOperations>[0]["validator"]> = {
  compile: () => (input) => {
    if (typeof input !== "string" && input !== null) throw new Error("Invalid input");
  },
  assertInput: () => {},
};

const token: ServiceToken<OperationProvider> = { name: "sample.ops", version: "1.0.0" };
const slot: UiToken = { name: "sample.theme", version: "1.0.0" };
const theme = (themeId: string) => uiPlugin(slot, { slot: "theme", version: "1.0.0", themeId });

function provider(handler: OperationProvider["operations"][number]["handler"], setup = () => {}): Plugin {
  return {
    manifest: { version: "0.1.0", id: "sample", requires: [], provides: [token] },
    setup(ctx) {
      setup();
      ctx.provide(token, {
        owner: "sample",
        prefix: "sample",
        operations: [
          {
            name: sampleRead.name,
            description: "Read sample",
            locales: { en: { title: "Read sample" }, ru: { title: "Чтение примера" } },
            permission: "read",
            inputSchema: { type: "string" },
            handler,
          },
        ],
      });
    },
  };
}

function createFixture(port: number, initial: Plugin) {
  const access = new AbortController();
  const registry = createOperations({
    host: {
      current: () => ({
        principal: { id: "reader" },
        workspaceId: "space",
        revision: "1",
        permissions: ["read"],
        signal: access.signal,
        opaque: undefined,
      }),
      subscribe: () => () => {},
    },
    validator: testValidator,
    providers: [{ token, owner: "sample", prefix: "sample" }],
  });
  const web = createWeb({ port, health: () => kernel.health(), plugins: () => [] }, [slot]);
  const kernel: ReturnType<typeof createKernel> = createKernel({
    plugins: [initial, registry, theme("v1"), web],
    grants: {
      sample: { provide: [token] },
      operations: { read: [token], provide: [operations] },
      web: { read: [operations, slot] },
      [slot.name]: { provide: [slot] },
    },
  });
  return kernel;
}

function client(port: number) {
  const origin = `http://127.0.0.1:${String(port)}`;
  return {
    read: (input: string) =>
      fetch(`${origin}/api/operations/invoke?name=${encodeURIComponent(sampleRead.name)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
        body: JSON.stringify(input),
      }),
    ui: async () => (await fetch(`${origin}/api/ui`)).text(),
  };
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port;
  await probe.stop();
  assert.ok(port);
  return port;
}

async function swapTheme(kernel: ReturnType<typeof createKernel>, http: ReturnType<typeof client>): Promise<void> {
  assert.match(await http.ui(), /"themeId":"v1"/);
  await kernel.replace(theme("v2"));
  assert.match(await http.ui(), /"themeId":"v2"/);
  assert.equal(kernel.observability.records().filter(({ message }) => message === "web.listening").length, 1);
}

void test("unsafe replacement leaves an in-flight and later HTTP operation on the original registry", async () => {
  const port = await freePort();
  const [entered, release] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
  const initial = provider(async (input) => {
    if (input === "held") {
      entered.resolve(undefined);
      await release.promise;
    }
    return "original";
  });
  const kernel = createFixture(port, initial);
  await kernel.start();
  const http = client(port);
  const held = http.read("held");
  let setups = 0;
  try {
    await entered.promise;
    const candidate = provider(
      () => Promise.resolve("replacement"),
      () => {
        setups++;
      },
    );
    await assert.rejects(() => kernel.replace(candidate), /required consumer.*operations/);
    const next = await http.read("new");
    release.resolve(undefined);
    const first = await held;
    for (const response of [first, next]) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { value: "original" });
    }
    assert.equal(setups, 0);
    await swapTheme(kernel, http);
  } finally {
    release.resolve(undefined);
    await held.catch(() => undefined);
    await kernel.stop();
  }
});

void test("kernel stop invalidates a retained operations registry", async () => {
  const kernel = createFixture(
    await freePort(),
    provider(() => Promise.resolve("original")),
  );
  await kernel.start();
  const registry = await kernel.use(operations, (value) => value);
  await kernel.stop();
  assert.throws(() => registry.list(), /Operations registry stopped/);
  await assert.rejects(sampleRead.call(registry, null), /Operations registry stopped/);
});
