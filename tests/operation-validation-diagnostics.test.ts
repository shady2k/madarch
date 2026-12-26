import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { compileSpec } from "../packages/operation-spec/src/index.ts";
import {
  operations,
  PublicOperationError,
  readOperationValidationIssues,
  type OperationProvider,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import type { OperationReceipt, ReceiptSink } from "../packages/contracts/operation-receipt/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { schemaKey } from "../plugins/platform/contract-validator/src/schema-key.ts";
import { MAX_RAW_ERRORS } from "../plugins/platform/contract-validator/src/validation.ts";
import { validators } from "../vendor/contract-validator/generated.mjs";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { entityInputs } from "../packages/entity-runtime/src/entity-inputs.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { updateSchema as automationUpdateSchema } from "../plugins/platform/automation-operations/src/automation.operation-schemas.ts";

const createUseCase = entityInputs(useCaseSchema).create;
const contract = createContractValidator();

void test("validation errors list concrete field paths, types and fixes without values", () => {
  const assertInput = contract.compile(createUseCase);
  const huge = `SECRET_${"x".repeat(500)}`;
  const input = {
    requestId: 42,
    name: "Name",
    goal: { nested: huge },
    participants: [],
    ownerId: "owner",
    password: "hunter2",
    token_test_123: "should-not-leak",
    [huge]: huge,
  };
  let failure: unknown;
  try {
    assertInput(input);
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof Error);
  assert.match(failure.message, /^Invalid input: missing required field "identifier"/);
  const issues = readOperationValidationIssues(failure);
  assert.ok(issues && issues.length > 0);
  const missing = issues.find((issue) => issue.code === "required" && issue.path === "$.identifier");
  assert.ok(missing);
  assert.equal(missing.fix, 'add the required field "identifier"');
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
  const wide: Record<string, unknown> = {
    requestId: "req-wide",
    name: "Wide",
    ownerId: "owner",
  };
  for (let i = 0; i < 5000; i += 1) {
    wide[`tok_key_${String(i)}`] = i;
  }
  let failure: unknown;
  try {
    assertInput(wide);
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof Error);
  const issues = readOperationValidationIssues(failure);
  assert.ok(issues && issues.length > 0 && issues.length <= 20);
  assert.ok(issues.some((issue) => issue.path === '$["<field>"]' && issue.code === "additionalProperties"));
  assert.doesNotMatch(JSON.stringify(issues), /tok_key_/);
  const rawValidator = validators.get(schemaKey(createUseCase)) as
    | (((value: unknown) => boolean) & { errors?: readonly unknown[] | null })
    | undefined;
  assert.ok(rawValidator);
  assert.equal(rawValidator(wide), false);
  assert.ok(Array.isArray(rawValidator.errors));
  assert.ok(rawValidator.errors.length <= MAX_RAW_ERRORS);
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
  let invalid: unknown;
  try {
    contract.assertInput({ payload: undefined });
  } catch (error) {
    invalid = error;
  }
  assert.ok(invalid instanceof Error);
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
  for (const name of ["requestId", "identifier", "name", "goal", "participants", "ownerId"])
    assert.ok(fields.required.includes(name), `missing required field ${name}`);
  for (const name of ["steps", "preconditions", "postconditions", "ownerEvidence"])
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
      {
        name: "use-case.create",
        description: "Create use case",
        permission: "use-case.create",
        mode: "write",
        inputSchema: createUseCase,
        handler: () => {
          onCall();
          return Promise.resolve({ id: "unexpected" });
        },
      },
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
    ops.invoke("use-case.create", {
      requestId: 7,
      name: "Missing fields",
      ownerId: "owner",
      password: "hunter2-secret",
      token_test_123: "secret-key-name",
      payload: huge,
    }),
    (error: unknown) => {
      assert.ok(error instanceof PublicOperationError);
      assert.equal(error.code, "validation");
      assert.match(error.message, /^Invalid input: /);
      const issues = readOperationValidationIssues(error);
      assert.ok(issues?.length);
      assert.ok(issues.some((issue) => issue.path === "$.requestId" && issue.code === "type"));
      assert.ok(issues.some((issue) => issue.path === '$["<field>"]' && issue.code === "additionalProperties"));
      assert.doesNotMatch(error.message, /password|hunter2-secret|token_test_123|secret-key-name/);
      assert.doesNotMatch(JSON.stringify(issues), /password|hunter2-secret|token_test_123|secret-key-name/);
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
    assert.doesNotMatch(
      JSON.stringify(receipts),
      /hunter2-secret|token_test_123|secret-key-name|password|PRIVATE_|y{100}/,
    );
  } finally {
    await kernel.stop();
  }
});
