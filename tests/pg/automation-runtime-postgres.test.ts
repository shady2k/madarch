import { createContractValidator } from "../../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  automationRuntime,
  automationStore,
  type AutomationRule,
  type AutomationRun,
  type AutomationStore,
} from "../../packages/contracts/automation/src/index.ts";
import { operations, operationRegistry, scopedOperations } from "../../packages/contracts/operations/src/index.ts";
import { queue, type Delivery } from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createAutomationRunOperations } from "../../plugins/platform/automation-operations/src/index.ts";
import { createQueuedAutomation } from "../../plugins/platform/automation/src/index.ts";
import { createOperations } from "../../plugins/platform/operations/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { createPostgresAutomationStorage } from "../../plugins/storage/automation/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL, queryCount } from "./pg-helpers.ts";

async function verifyCancelled(store: AutomationStore, workspaceId: string, runId: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const run = await store.getRun(workspaceId, runId, NO_ABORT());
    if (run?.finishedAt) {
      assert.equal(run.status, "cancelled");
      return;
    }
    await Bun.sleep(25);
  }
  assert.fail("Cancellation was not persisted");
}

async function verifyProgress(store: AutomationStore, run: AutomationRun, signal: AbortSignal) {
  assert.equal((await store.listProgress(run.workspaceId, run.runId, signal)).length, 1);
}

function worker(entered: (input: unknown) => void) {
  return createQueuedAutomation(async (rule, run, signal, report) => {
    await report({ at: run.startedAt, kind: "progress", value: "working" });
    entered(rule.input);
    if (!signal.aborted) {
      await new Promise<void>((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });
    }
    return "cancelled";
  });
}

function fixture(rule: AutomationRule, entered?: (input: unknown) => void) {
  const host = {
    current: () => ({
      workspaceId: rule.workspaceId,
      principal: { id: rule.principalId },
      revision: "1",
      permissions: ["automation.write"],
      signal: NO_ABORT(),
      opaque: undefined,
    }),
    subscribe: () => () => undefined,
  };
  const pgStorage = createPostgresAutomationStorage();
  return createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL }),
      pgStorage,
      createPgBossQueue(Boolean(entered)),
      entered ? worker(entered) : createQueuedAutomation(),
      createOperations({ validator: createContractValidator(), host, ruleHost: () => host, allowRegistration: true }),
      createAutomationRunOperations(),
    ],
    grants: {
      ...PG_GRANTS,
      "automation-storage-postgres": { read: [storage], provide: pgStorage.manifest.provides },
      "pg-boss": { read: [storage], provide: [queue] },
      "automation-runtime": {
        read: [automationStore, queue, scopedOperations],
        provide: [automationRuntime],
      },
      operations: { read: [], provide: [operations, operationRegistry, scopedOperations] },
      "automation-run-operations": {
        read: [operationRegistry, automationRuntime, automationStore],
        provide: [],
      },
    },
  });
}

const dispatchInput = (depth: number): unknown =>
  Array.from({ length: depth }).reduce<unknown>((value) => [value], { source: "one-time" });
async function startRun(kernel: ReturnType<typeof createKernel>, rule: AutomationRule): Promise<AutomationRun> {
  const receipt = await kernel.use(operations, async (ops) => {
    const start = (depth: number) =>
      ops.invoke("automation.run.start", { id: rule.ruleId, revision: rule.revision, input: dispatchInput(depth) });
    await assert.rejects(() => start(63), /Invalid input/);
    return start(62);
  });
  return (receipt as { value: AutomationRun }).value;
}

async function verifyDefaults(kernel: ReturnType<typeof createKernel>, rule: AutomationRule, signal: AbortSignal) {
  const saved = await kernel.use(automationStore, (store) => store.getRule(rule.workspaceId, rule.ruleId, signal));
  assert.deepEqual(saved?.input, { source: "saved-default" });
}
void test(
  "PostgreSQL queue dispatches a persisted automation run and records cancellation",
  { timeout: 15000 },
  async () => {
    const started = Promise.withResolvers<unknown>();
    const signal = NO_ABORT();
    const rule: AutomationRule = {
      workspaceId: crypto.randomUUID(),
      ruleId: "fill",
      revision: "1",
      name: "Fill",
      principalId: "alice",
      enabled: true,
      trigger: { manual: true },
      input: { source: "saved-default" },
      operation: "fill.run",
      permissions: [],
    };
    const client = fixture(rule);
    const kernel = fixture(rule, started.resolve);
    try {
      await kernel.start();
      await client.start();
      await kernel.use(automationStore, (store) => store.saveRule(rule, null, signal));
      const run = await startRun(client, rule);
      assert.equal(run.status, "queued");
      assert.deepEqual(await started.promise, dispatchInput(62));
      await verifyDefaults(kernel, rule, signal);
      await kernel.use(automationStore, (store) => verifyProgress(store, run, signal));
      await kernel.use(automationRuntime, async (runtime) => {
        assert.equal(await runtime.cancel(rule.workspaceId, run.runId, "bob", signal), false);
      });
      await client.use(operations, (ops) => ops.invoke("automation.run.cancel", { id: run.runId }));
      await kernel.use(automationStore, async (store) => {
        await verifyCancelled(store, rule.workspaceId, run.runId);
        assert.equal((await store.listProgress(rule.workspaceId, run.runId, signal)).length, 1);
      });
    } finally {
      await client.stop();
      await kernel.stop();
    }
  },
);

void test(
  "delayed PostgreSQL events do not run a replaced rule, but fresh events run its new revision once",
  { timeout: 20000 },
  async () => {
    const workspaceId = crypto.randomUUID();
    const v1: AutomationRule = {
      workspaceId,
      ruleId: "event-rule",
      revision: "1",
      name: "Event rule",
      principalId: "alice",
      enabled: true,
      trigger: { topic: "entity.created" },
      operation: "fill.run",
      permissions: [],
    };
    const v2 = { ...v1, revision: "2" };
    const producer = fixture(v1);
    const consumer = fixture(v2, () => undefined);
    const signal = NO_ABORT();
    const event = (id: string): Delivery => ({
      channel: "automation",
      subscriptionId: "automation.event",
      notBefore: new Date().toISOString(),
      event: { id, workspaceId, topic: "entity.created", payload: null },
    });
    try {
      await producer.start();
      await producer.use(automationStore, async (store) => {
        assert.ok(await store.saveRule(v1, null, signal));
        await producer.use(queue, (q) => q.enqueue([event("delayed")], signal));
        assert.ok(await store.saveRule(v2, v1.revision, signal));
        await Bun.sleep(5); // The delivery clock has millisecond precision; PostgreSQL's save clock does not.
        const fresh = event("fresh");
        await producer.use(queue, (q) => q.enqueue([fresh, fresh], signal));
      });
      await consumer.start();
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const completed = await queryCount(
          `SELECT count(*)::int AS cnt FROM madarch_pgboss.job
           WHERE name = 'madarch-automation' AND state = 'completed'
             AND data->>'subscriptionId' = 'automation.event' AND data->'event'->>'workspaceId' = $1`,
          [workspaceId],
        );
        if (completed === 2) {
          const runs = await producer.use(automationStore, (store) => store.listRuns(workspaceId, signal));
          assert.deepEqual(
            runs.map(({ ruleRevision, trigger }) => ({ ruleRevision, trigger })),
            [{ ruleRevision: v2.revision, trigger: { kind: "event", topic: "entity.created", eventId: "fresh" } }],
          );
          return;
        }
        await Bun.sleep(25);
      }
      assert.fail("Both persisted source deliveries must complete");
    } finally {
      await consumer.stop();
      await producer.stop();
    }
  },
);
