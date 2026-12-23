import assert from "node:assert/strict";
import { expect, test } from "bun:test";
import { operations, type OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";

const token: ServiceToken<{ nested: { write(input: unknown): string }; open(): { write(input: unknown): string } }> = {
  name: "example",
  version: "1.0.0",
  contract: { requiredMethods: ["nested.write", "open"], nested: ["nested"], facades: ["open"] },
};

function setup(mode: "strict" | "boundary", calls: string[]) {
  const validator = createContractValidator({ mode });
  const provider: Plugin = {
    manifest: { id: "example", requires: [], provides: [token.name] },
    setup(ctx) {
      const nested = { write: () => (calls.push("write"), "ok") };
      ctx.provide(token, Object.freeze({ nested: Object.freeze(nested), open: () => nested }));
    },
  };
  return createKernel({
    plugins: [validator, provider],
    grants: { [validator.manifest.id]: {}, example: { provide: [token.name] } },
    interceptServiceCall: validator.interceptServiceCall,
  });
}

test("strict validates nested methods and returned facades before dispatch", async () => {
  const calls: string[] = [];
  const kernel = setup("strict", calls);
  try {
    await kernel.start();
    await kernel.use(token, (service) => {
      expect(() => service.nested.write({ fn: () => 0 })).toThrow("JSON data");
      expect(() => service.open().write(new Map())).toThrow("plain object");
      expect(service.nested.write({ id: "ok" })).toBe("ok");
    });
    expect(calls).toEqual(["write"]);
  } finally {
    await kernel.stop();
  }
});

test("boundary skips deep validation for a trusted internal service", async () => {
  const calls: string[] = [];
  const kernel = setup("boundary", calls);
  try {
    await kernel.start();
    expect(await kernel.use(token, (service) => service.nested.write({ fn: () => 0 }))).toBe("ok");
    expect(calls).toEqual(["write"]);
  } finally {
    await kernel.stop();
  }
});

test("untrusted descriptors are refused without invoking their loader", async () => {
  let loads = 0;
  const external = { trust: "untrusted" as const, id: "external", load: () => ++loads };
  const kernel = createKernel({ plugins: [external] });
  await assert.rejects(kernel.start(), { code: "SANDBOX_UNAVAILABLE" });
  await assert.rejects(kernel.replace(external), { code: "SANDBOX_UNAVAILABLE" });
  await assert.rejects(
    kernel.recover(external, () => Promise.resolve(), 1),
    { code: "SANDBOX_UNAVAILABLE" },
  );
  expect(loads).toBe(0);
  await kernel.stop();
});

test("an untrusted watchdog fallback prevents activation without invoking the loader", async () => {
  let executions = 0;
  const plugin: Plugin = {
    manifest: { id: "example", requires: [], provides: [] },
    setup() {
      executions++;
    },
  };
  const kernel = createKernel({
    plugins: [plugin],
    grants: { example: {} },
    watchdog: {
      plugin: { trust: "untrusted", id: "external", load: () => ++executions },
      failure: () => Promise.resolve(),
      wait: () => Promise.resolve(),
      limit: 1,
    },
  });
  try {
    await assert.rejects(kernel.start(), { code: "SANDBOX_UNAVAILABLE" });
    expect(executions).toBe(0);
  } finally {
    await kernel.stop();
  }
});

test("provide rejects a missing required method before publication", async () => {
  const incomplete: Plugin = {
    manifest: { id: "example", requires: [], provides: [token.name] },
    setup(ctx) {
      ctx.provide(token, { nested: {}, open() {} } as unknown as NonNullable<typeof token.type>);
    },
  };
  const kernel = createKernel({ plugins: [incomplete], grants: { example: { provide: [token.name] } } });
  try {
    await assert.rejects(kernel.start(), /nested.write/);
    expect(kernel.health().ready).toBe(false);
  } finally {
    await kernel.stop();
  }
});

function operationProvider(token: ServiceToken<OperationProvider>, calls: string[]): Plugin {
  return {
    manifest: { id: "example", requires: [], provides: [token.name] },
    setup(ctx) {
      ctx.provide(token, {
        owner: "example",
        prefix: "example",
        operations: [
          {
            name: "example.write",
            description: "Write example",
            permission: "example.write",
            mode: "write",
            inputSchema: { type: "object", additionalProperties: false, description: "An empty input" },
            validate: () => (calls.push("validate"), true),
            handler: () => (calls.push("handler"), Promise.resolve("ok")),
          },
        ],
      });
    },
  };
}

test("boundary runs a declarative schema before additional validation and dispatch", async () => {
  const calls: string[] = [];
  const validator = createContractValidator();
  const providerToken: ServiceToken<OperationProvider> = { name: "example.operations", version: "1.0.0" };
  const provider = operationProvider(providerToken, calls);
  const host = {
    current: () => ({
      principal: { id: "example" },
      workspaceId: "workspace",
      revision: "1",
      opaque: null,
      signal: new AbortController().signal,
      permissions: ["example.write"],
    }),
    subscribe: () => () => {},
  };
  const ops = createOperations({
    host,
    validator,
    providers: [{ token: providerToken, owner: "example", prefix: "example" }],
  });
  const kernel = createKernel({
    plugins: [provider, ops],
    grants: {
      example: { provide: [providerToken.name] },
      operations: { read: [providerToken.name], provide: [operations.name] },
    },
  });
  try {
    await kernel.start();
    await kernel.use(operations, async (service) => {
      await assert.rejects(service.invoke("example.write", { unexpected: 42 }), /Invalid input/);
      expect(calls).toEqual([]);
      expect(await service.invoke("example.write", {})).toBe("ok");
      expect(calls).toEqual(["validate", "handler"]);
    });
  } finally {
    await kernel.stop();
  }
});
