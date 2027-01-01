import { test } from "node:test";
import assert from "node:assert/strict";
import { isJsonValue, type JsonValue } from "../packages/contracts/object/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { compileSpec } from "../packages/operation-spec/src/index.ts";
import {
  defineOperation,
  operations,
  PublicOperationError,
  readOperationValidationIssues,
  type OperationProvider,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import type { OperationReceipt, ReceiptSink } from "../packages/contracts/operation-receipt/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { entityInputs } from "../packages/entity-runtime/src/entity-inputs.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { updateSchema as automationUpdateSchema } from "../plugins/platform/automation-operations/src/automation.operation-schemas.ts";

const createUseCase = entityInputs(useCaseSchema).create;
const contract = createContractValidator();
const validationOperation = defineOperation<JsonValue, { id: string }>("use-case.create", (raw) => {
  assert.ok(raw && typeof raw === "object" && "id" in raw && typeof raw.id === "string");
  return { id: raw.id };
});

function validationFailure(check: () => void): Error {
  try {
    check();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail("Expected input validation to throw");
}

void test("validation errors list concrete field paths, types and fixes without values", () => {
  const assertInput = contract.compile(createUseCase);
  const huge = `SECRET_${"x".repeat(500)}`;
  const input = {
    requestId: 42,
    goal: { nested: huge },
    participants: [],
    ownerId: "owner",
    password: "hunter2",
    token_test_123: "should-not-leak",
    [huge]: huge,
  };
  const failure = validationFailure(() => {
    assertInput(input);
  });
  assert.match(failure.message, /^Invalid input: missing required field "name"/);
  const issues = readOperationValidationIssues(failure);
  assert.ok(issues && issues.length > 0);
  const missing = issues.find((issue) => issue.code === "required" && issue.path === "$.name");
  assert.ok(missing);
  assert.equal(missing.fix, 'add the required field "name"');
  assert.ok(issues.some((issue) => issue.path === "$.requestId" && issue.code === "type"));
  assert.ok(issues.some((issue) => issue.path === "$.goal" && issue.code === "type"));
  assert.ok(issues.some((issue) => issue.path === '$["<field>"]' && issue.code === "additionalProperties"));
  assert.ok(issues.every((issue) => issue.path && issue.code && issue.message && issue.fix));
  assert.doesNotMatch(failure.message, /hunter2|SECRET_|nested|password|token_test_123|should-not-leak/);
  assert.doesNotMatch(JSON.stringify(issues), /hunter2|SECRET_|nested|password|token_test_123|should-not-leak/);
  assert.ok(Object.isFrozen(issues));
  assert.ok(Object.isFrozen(issues[0]));
});

void test("validation bounds diagnostics on wide objects with thousands of unknown keys", () => {
  const assertInput = contract.compile(createUseCase);
  const wide: Record<string, string | number> = {
    requestId: "req-wide",
    name: "Wide",
    ownerId: "owner",
  };
  for (let i = 0; i < 5000; i += 1) {
    wide[`tok_key_${String(i)}`] = i;
  }
  const failure = validationFailure(() => {
    assertInput(wide);
  });
  const issues = readOperationValidationIssues(failure);
  assert.ok(issues && issues.length > 0 && issues.length <= 20);
  assert.ok(issues.some((issue) => issue.path === '$["<field>"]' && issue.code === "additionalProperties"));
  assert.doesNotMatch(JSON.stringify(issues), /tok_key_/);
});

void test("validation rejects inputs exceeding the JSON node budget before Ajv runs", () => {
  const assertInput = contract.compile(createUseCase);
  const huge: Record<string, string> = {
    requestId: "req-too-large",
    name: "Too many keys",
    ownerId: "owner",
  };
  for (let i = 0; i < 10_500; i += 1) {
    huge[`arbitrary_key_${String(i)}`] = `val_${String(i)}`;
  }
  const failure = validationFailure(() => {
    assertInput(huge);
  });
  const issues = readOperationValidationIssues(failure);
  assert.ok(issues);
  assert.equal(issues.length, 1);
  const first = issues[0];
  assert.ok(first);
  assert.equal(first.path, "$");
  assert.equal(first.code, "size");
  assert.doesNotMatch(failure.message, /arbitrary_key_|val_/);
  assert.doesNotMatch(JSON.stringify(issues), /arbitrary_key_|val_/);
});

void test("validation rejects getters and non-JSON values without invoking getters", () => {
  const assertInput = contract.compile(createUseCase);
  let getterCalls = 0;
  const accessor = Object.defineProperty({}, "requestId", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "secret";
    },
  });
  assert.throws(() => {
    assertInput(accessor);
  }, /Invalid input: input must be plain JSON data/);
  assert.equal(getterCalls, 0);
  const invalid = validationFailure(() => {
    contract.assertInput({ payload: undefined });
  });
  assert.match(invalid.message, /^Invalid input: input must be plain JSON data$/);
  assert.equal(readOperationValidationIssues(invalid)?.[0]?.code, "json");
});

void test("operation descriptors expose required, optional, allowed and variant input fields", () => {
  const createDesc = compileSpec(
    { owner: "entity", prefix: "use-case" },
    {
      name: "use-case.create",
      description: "Create use case",
      permission: "use-case.create",
      inputSchema: createUseCase,
      handler: () => Promise.resolve({}),
    },
    contract.compile,
  ).descriptor;
  const fields = createDesc.inputFields;
  assert.ok(fields);
  for (const name of ["requestId", "name", "goal", "participants", "ownerId"])
    assert.ok(fields.required.includes(name), `missing required field ${name}`);
  for (const name of ["identifier", "steps", "preconditions", "postconditions", "ownerEvidence"])
    assert.ok(fields.allowed.includes(name), `missing allowed field ${name}`);
  assert.ok(!fields.optional.includes("requestId"));
  assert.equal(Object.isFrozen(fields.required), true);

  const updateDesc = compileSpec(
    { owner: "automation", prefix: "automation" },
    {
      name: "automation.update",
      description: "Update automation",
      permission: "automation.write",
      inputSchema: automationUpdateSchema,
      handler: () => Promise.resolve({}),
    },
    contract.compile,
  ).descriptor;
  const variantFields = updateDesc.inputFields;
  assert.ok(variantFields);
  assert.deepEqual([...variantFields.required], ["id", "revision", "enabled"]);
  assert.equal(variantFields.variants?.length, 2);
  assert.ok(variantFields.variants.some((variant) => variant.required.includes("enabled")));
  assert.ok(variantFields.variants.some((variant) => variant.required.includes("trigger")));
});

function validationProvider(token: ServiceToken<OperationProvider>, onCall: () => void): Plugin {
  const provider: OperationProvider = {
    owner: "validation",
    prefix: "use-case",
    operations: [
      validationOperation.implement({
        description: "Create use case",
        locales: { en: { title: "Create use case" }, ru: { title: "Создать сценарий" } },
        permission: "use-case.create",
        mode: "write",
        inputSchema: createUseCase,
        parseInput: (raw) => {
          assert.ok(isJsonValue(raw));
          return raw;
        },
        handler: () => {
          onCall();
          return Promise.resolve({ id: "unexpected" });
        },
      }),
    ],
  };
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "validation-provider", requires: [], provides: [token] },
    setup: (ctx) => {
      ctx.provide(token, provider);
    },
  };
  return plugin;
}

function validationKernel(
  token: ServiceToken<OperationProvider>,
  plugin: Plugin,
  sink: ReceiptSink,
): ReturnType<typeof createKernel> {
  const host = {
    current: () => ({
      principal: { id: "owner" },
      workspaceId: "ws-validation",
      revision: "1",
      permissions: ["use-case.create"],
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
  return createKernel({
    plugins: [
      plugin,
      createOperations({
        host,
        validator: contract,
        providers: [{ token, owner: "validation", prefix: "use-case" }],
        onReceipt: sink,
      }),
    ],
    grants: {
      "validation-provider": { read: [], provide: [token] },
      operations: { read: [token], provide: [operations] },
    },
  });
}

async function expectRejectedInvocation(ops: Pick<Operations, "invoke">, huge: string): Promise<void> {
  await assert.rejects(
    validationOperation.call(ops, {
      requestId: 7,
      name: "Missing fields",
      ownerId: "owner",
      password: "hunter2-secret",
      token_test_123: "secret-key-name",
      payload: huge,
      customUnknownKey: "custom-unknown-value-999",
    }),
    (error: Error) => {
      assert.ok(error instanceof PublicOperationError);
      assert.equal(error.code, "validation");
      assert.match(error.message, /^Invalid input: /);
      const issues = readOperationValidationIssues(error);
      assert.ok(issues?.length);
      assert.ok(issues.some((issue) => issue.path === "$.requestId" && issue.code === "type"));
      assert.ok(issues.some((issue) => issue.path === '$["<field>"]' && issue.code === "additionalProperties"));
      assert.doesNotMatch(
        error.message,
        /password|hunter2-secret|token_test_123|secret-key-name|customUnknownKey|custom-unknown-value-999/,
      );
      assert.doesNotMatch(
        JSON.stringify(issues),
        /password|hunter2-secret|token_test_123|secret-key-name|customUnknownKey|custom-unknown-value-999/,
      );
      return true;
    },
  );
}

void test("receipts and events retain only safe validation issue summaries", async () => {
  const token: ServiceToken<OperationProvider> = { name: "validation.ops", version: "1.0.0" };
  let handlerCalls = 0;
  const plugin = validationProvider(token, () => {
    handlerCalls += 1;
  });
  const receipts: OperationReceipt[] = [];
  const sink: ReceiptSink = {
    append: (receipt) => {
      receipts.push(receipt);
    },
  };
  const kernel = validationKernel(token, plugin, sink);
  await kernel.start();
  try {
    const huge = `PRIVATE_${"y".repeat(1000)}`;
    await kernel.use(operations, async (ops) => {
      await expectRejectedInvocation(ops, huge);
    });
    assert.equal(handlerCalls, 0);
    assertSafeValidationReceipt(receipts);
  } finally {
    await kernel.stop();
  }
});

function assertSafeValidationReceipt(receipts: readonly OperationReceipt[]): void {
  assert.equal(receipts.length, 1);
  const receipt = receipts[0];
  assert.ok(receipt);
  const response = receipt.response;
  assert.ok(response);
  assert.equal(receipt.outcome, "failed");
  assert.equal(response.kind, "validation");
  const recordedIssues = response.issues;
  assert.ok(recordedIssues?.length);
  assert.ok(recordedIssues.some((issue) => issue.path === "$.requestId" && issue.fix.length > 0));
  assert.equal(
    receipt.safeArgs && typeof receipt.safeArgs === "object" && "customUnknownKey" in receipt.safeArgs,
    false,
  );
  assert.doesNotMatch(
    JSON.stringify(receipts),
    /hunter2-secret|token_test_123|secret-key-name|password|PRIVATE_|y{100}|customUnknownKey|custom-unknown-value-999/,
  );
}

function unauthorizedKernel(token: ServiceToken<OperationProvider>, plugin: Plugin, sink: ReceiptSink) {
  return createKernel({
    plugins: [
      plugin,
      createOperations({
        host: {
          current: () => ({
            principal: { id: "viewer" },
            workspaceId: "ws-validation",
            revision: "1",
            permissions: [],
            opaque: undefined,
            signal: new AbortController().signal,
          }),
          subscribe: () => () => {},
        },
        validator: contract,
        providers: [{ token, owner: "validation", prefix: "use-case" }],
        onReceipt: sink,
      }),
    ],
    grants: {
      "validation-provider": { read: [], provide: [token] },
      operations: { read: [token], provide: [operations] },
    },
  });
}

async function expectDeniedInvocation(ops: Pick<Operations, "invoke">): Promise<void> {
  await assert.rejects(
    validationOperation.call(ops, { customUnknownKey: "custom-unknown-value-999" }),
    (error: Error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "Operation not found");
      assert.equal(readOperationValidationIssues(error), undefined);
      return true;
    },
  );
}

void test("unauthorized invocations fail closed without revealing validation details", async () => {
  const token: ServiceToken<OperationProvider> = { name: "validation.auth", version: "1.0.0" };
  let handlerCalls = 0;
  const plugin = validationProvider(token, () => {
    handlerCalls += 1;
  });
  const receipts: OperationReceipt[] = [];
  const sink: ReceiptSink = {
    append: (receipt) => {
      receipts.push(receipt);
    },
  };
  const kernel = unauthorizedKernel(token, plugin, sink);
  await kernel.start();
  try {
    await kernel.use(operations, expectDeniedInvocation);
    assert.equal(handlerCalls, 0);
    assert.equal(receipts.length, 1);
    const receipt = receipts[0];
    assert.ok(receipt);
    assert.equal(receipt.outcome, "denied");
    assert.deepEqual(receipt.response, { kind: "denied" });
    assert.equal(receipt.safeArgs, null);
    assert.doesNotMatch(JSON.stringify(receipts), /customUnknownKey|custom-unknown-value-999/);
  } finally {
    await kernel.stop();
  }
});
