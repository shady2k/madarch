import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { expect, test } from "bun:test";
import {
  operationRegistry,
  operations,
  type OperationProvider,
  type OperationSpec,
} from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { entityInputs } from "../packages/entity-runtime/src/entity-inputs.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";

type WriteFixtureInput = { id: string } | { fn: () => number } | Map<string, string>;
type WriteFixture = { write(input: WriteFixtureInput): string };
const token: ServiceToken<{ nested: WriteFixture; open(): WriteFixture }> = {
  name: "example",
  version: "1.0.0",
  contract: { requiredMethods: ["nested.write", "open"], nested: ["nested"], facades: ["open"] },
};

function setup(mode: "strict" | "boundary", calls: string[]) {
  const validator = createContractValidator({ mode });
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "example", requires: [], provides: [token] },
    setup(ctx) {
      const nested = { write: () => (calls.push("write"), "ok") };
      ctx.provide(token, Object.freeze({ nested: Object.freeze(nested), open: () => nested }));
    },
  };
  return createKernel({
    plugins: [validator, provider],
    grants: { [validator.manifest.id]: {}, example: { provide: [token] } },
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
    manifest: { version: "0.1.0", id: "example", requires: [], provides: [] },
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
    manifest: { version: "0.1.0", id: "example", requires: [], provides: [token] },
    setup(ctx) {
      const incompleteToken: ServiceToken<{ nested: object; open(): void }> = token;
      ctx.provide(incompleteToken, { nested: {}, open() {} });
    },
  };
  const kernel = createKernel({ plugins: [incomplete], grants: { example: { provide: [token] } } });
  try {
    await assert.rejects(kernel.start(), /nested.write/);
    expect(kernel.health().ready).toBe(false);
  } finally {
    await kernel.stop();
  }
});

function operationProvider(
  token: ServiceToken<OperationProvider>,
  calls: string[],
  inputSchema: OperationSpec["inputSchema"] = entityInputs(useCaseSchema).update,
): Plugin {
  return {
    manifest: { version: "0.1.0", id: "example", requires: [], provides: [token] },
    setup(ctx) {
      ctx.provide(token, {
        owner: "example",
        prefix: "example",
        operations: [
          {
            name: "example.write",
            description: "Write example",
            locales: { en: { title: "Write example" }, ru: { title: "Запись примера" } },
            permission: "example.write",
            mode: "write",
            inputSchema,
            validate: () => (calls.push("validate"), true),
            handler: () => (calls.push("handler"), Promise.resolve("ok")),
          },
        ],
      });
    },
  };
}

const registryTestHost = {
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

const exampleWrite = defineEntityTestOperation("example.write", z.string());

test("boundary runs a declarative schema before additional validation and dispatch", async () => {
  const calls: string[] = [];
  const validator = createContractValidator();
  const providerToken: ServiceToken<OperationProvider> = { name: "example.operations", version: "1.0.0" };
  const provider = operationProvider(providerToken, calls);
  const ops = createOperations({
    host: registryTestHost,
    validator,
    providers: [{ token: providerToken, owner: "example", prefix: "example" }],
  });
  const kernel = createKernel({
    plugins: [provider, ops],
    grants: {
      example: { provide: [providerToken] },
      operations: { read: [providerToken], provide: [operations] },
    },
  });
  try {
    await kernel.start();
    await kernel.use(operations, async (service) => {
      await assert.rejects(
        exampleWrite.call(service, { id: "one", requestId: "one", patch: { unexpected: 42 } }),
        /Invalid input/,
      );
      await assert.rejects(
        exampleWrite.call(service, { id: "one", requestId: "one", patch: { steps: null }, extraField: true }),
        /Invalid input/,
      );
      expect(calls).toEqual([]);
      expect(await exampleWrite.call(service, { id: "one", requestId: "one", patch: { steps: null } })).toBe("ok");
      expect(calls).toEqual(["validate", "handler"]);
    });
  } finally {
    await kernel.stop();
  }
});

function exampleProviderWithMissingSchema() {
  const operation = {
    name: "example.write",
    description: "Write",
    permission: "example.write",
    mode: "write",
    inputSchema: entityInputs(useCaseSchema).update,
    handler: () => Promise.resolve("ok"),
  } as const;
  const binding = { owner: "example", prefix: "example" };
  const absent = { ...operation, name: "example.missing", inputSchema: { type: "string", maxLength: 777 } } as const;
  return { ...binding, operations: [operation, absent] };
}

test("dynamic registration does not publish any part of a provider with an unavailable schema", async () => {
  const options = { host: registryTestHost, allowRegistration: true };
  for (const validator of [undefined, createContractValidator()]) {
    const registered = createOperations(validator ? { ...options, validator } : options);
    const kernel = createKernel({
      plugins: [registered],
      grants: { operations: { provide: registered.manifest.provides } },
    });
    try {
      await kernel.start();
      const provider = exampleProviderWithMissingSchema();
      await kernel.use(operationRegistry, (registry) => {
        const expected = validator ? /example\.missing;.*regenerate/ : /example\.write;.*configure/;
        expect(() => registry.register(provider, provider)).toThrow(expected);
      });
      await kernel.use(operations, (api) => {
        expect(api.list()).toEqual([]);
      });
    } finally {
      await kernel.stop();
    }
  }
});
