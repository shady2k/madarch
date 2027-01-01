import assert from "node:assert/strict";
import { test } from "node:test";
import {
  automationStore,
  type AutomationRule,
  type AutomationStore,
} from "../packages/contracts/automation/src/index.ts";
import { defineOperation, operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import {
  automationOperations,
  createAutomationOperations,
} from "../plugins/platform/automation-operations/src/index.ts";
import { createAutomationRule } from "../plugins/platform/automation-operations/src/write-operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";

function unexpectedStoreCall(): never {
  throw new Error("Unexpected automation storage call in rule toggle test");
}

function memoryStore(): AutomationStore {
  const rules = new Map<string, AutomationRule>();
  return {
    listRules: (workspaceId: string) =>
      Promise.resolve([...rules.values()].filter((r) => r.workspaceId === workspaceId)),
    getRule: (workspaceId: string, ruleId: string) => {
      const rule = rules.get(ruleId);
      return Promise.resolve(rule?.workspaceId === workspaceId ? rule : undefined);
    },
    saveRule: (rule: AutomationRule, expectedRevision: string | null) => {
      const existing = rules.get(rule.ruleId);
      if (expectedRevision === null) {
        if (existing) return Promise.resolve(false);
      } else if (!existing || existing.revision !== expectedRevision) {
        return Promise.resolve(false);
      }
      rules.set(rule.ruleId, rule);
      return Promise.resolve(true);
    },
    deleteRule: (workspaceId: string, ruleId: string, expectedRevision: string) => {
      const existing = rules.get(ruleId);
      if (!existing || existing.workspaceId !== workspaceId || existing.revision !== expectedRevision)
        return Promise.resolve(false);
      rules.delete(ruleId);
      return Promise.resolve(true);
    },
    schedules: unexpectedStoreCall,
    cancelRunningRun: unexpectedStoreCall,
    listRuns: unexpectedStoreCall,
    getRun: unexpectedStoreCall,
    createRun: unexpectedStoreCall,
    queueRun: unexpectedStoreCall,
    claimRun: unexpectedStoreCall,
    cancelQueuedRun: unexpectedStoreCall,
    finishRun: unexpectedStoreCall,
    appendProgress: unexpectedStoreCall,
    listProgress: unexpectedStoreCall,
  };
}

function makeKernel(store: AutomationStore, principalId: () => string, permissions: readonly string[]) {
  return createKernel({
    plugins: [
      {
        manifest: { id: "memory-automation-store", version: "0.1.0", requires: [], provides: [automationStore] },
        setup(ctx) {
          ctx.provide(automationStore, store);
        },
      },
      createAutomationOperations(() => permissions),
      createOperations({
        validator: createContractValidator(),
        host: {
          current: () => ({
            workspaceId: "ws-1",
            principal: { id: principalId() },
            revision: "1",
            permissions,
            signal: new AbortController().signal,
            opaque: undefined,
          }),
          subscribe: () => () => undefined,
        },
        providers: [{ token: automationOperations, owner: "automation-operations", prefix: "automation" }],
      }),
    ],
    grants: {
      "memory-automation-store": { read: [], provide: [automationStore] },
      "automation-operations": { read: [automationStore], provide: [automationOperations] },
      operations: { read: [automationOperations], provide: [operations] },
    },
  });
}

type RuleUpdate = { id: string; revision: string; enabled: boolean } & (
  | { name: string; trigger: { topic: string }; operation: string }
  | { name?: never }
);

const updateRule = defineOperation<RuleUpdate, { value: ReturnType<typeof graphRow.parse> & { revision: string } }>(
  "automation.rule.update",
  (raw) => {
    const receipt = graphRow.parse(raw);
    assert.equal(receipt.outcome, "committed");
    const value = graphRow.parse(receipt.value);
    assert.ok(typeof value.revision === "string");
    return { value: { ...value, revision: value.revision } };
  },
);

async function exerciseToggle(ops: Operations, setActor: (id: string) => void) {
  const created = await createAutomationRule.call(ops, {
    name: "Sources sync",
    enabled: true,
    trigger: { topic: "source.changed" },
    operation: "fill.run",
    input: { revision: "HEAD", extra: 42 },
  });
  const { ruleId: id, revision } = created.value;
  const toggled = await updateRule.call(ops, {
    id,
    revision,
    enabled: false,
  });
  assert.equal(toggled.value.enabled, false);
  assert.equal(toggled.value.name, "Sources sync");
  assert.deepEqual(toggled.value.trigger, { topic: "source.changed" });
  assert.equal(toggled.value.operation, "fill.run");
  assert.deepEqual(toggled.value.input, { revision: "HEAD", extra: 42 });
  assert.notEqual(toggled.value.revision, revision);
  await assert.rejects(() => updateRule.call(ops, { id, revision, enabled: true }));
  setActor("mallory");
  await assert.rejects(() => updateRule.call(ops, { id, revision: toggled.value.revision, enabled: true }));
  setActor("alice");
  const fullCleared = await updateRule.call(ops, {
    id,
    revision: toggled.value.revision,
    name: "Sources sync",
    enabled: true,
    trigger: { topic: "source.changed" },
    operation: "fill.run",
  });
  assert.equal(fullCleared.value.enabled, true);
  assert.equal(Object.hasOwn(fullCleared.value, "input"), false);
}

void test("partial automation.rule.update toggles enabled while preserving input, trigger, and operation", async () => {
  const store = memoryStore();
  let actor = "alice";
  const perms = ["automation.read", "automation.write", "fill.write"];
  const kernel = makeKernel(store, () => actor, perms);
  await kernel.start();
  try {
    await kernel.use(operations, (ops: Operations) =>
      exerciseToggle(ops, (next) => {
        actor = next;
      }),
    );
  } finally {
    await kernel.stop();
  }
});
