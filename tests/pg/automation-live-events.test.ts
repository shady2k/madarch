import assert from "node:assert/strict";
import { test } from "node:test";
import { automationStore, type AutomationRun } from "../../packages/contracts/automation/src/index.ts";
import { platformEvents, queue, type PlatformEvent } from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { eventLog, eventLogAppended } from "../../packages/contracts/event-log/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createContractValidator } from "../../plugins/platform/contract-validator/src/index.ts";
import { createEvents } from "../../plugins/platform/events/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { createPostgresAutomationStorage } from "../../plugins/storage/automation/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL } from "./pg-helpers.ts";

const topics = ["automation.run.started", "automation.run.finished", "automation.run.cancelled"];
const version = "1.0.0";

function fixture(workspaceId: string, seen: PlatformEvent[]) {
  const store = createPostgresAutomationStorage(true);
  const subscription = {
    ...platformEvents,
    extensions: topics.map((id) => ({ slot: "event.subscription", id, eventVersion: version })),
  };
  const registry: Parameters<typeof createEvents>[0]["eventRegistry"] = () => kernel.events();
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL }),
      createPgBossQueue(),
      createEvents({ eventRegistry: registry, compile: createContractValidator().compile }),
      store,
      {
        manifest: { id: "listener", version, requires: [subscription], provides: [] },
        setup(ctx) {
          const events = ctx.get(platformEvents);
          assert.ok(events);
          for (const topic of topics) {
            const off = events.subscribe({ id: topic, workspaceId, topic }, (event) => {
              seen.push(event);
              return Promise.resolve();
            });
            ctx.effect(() => off);
          }
        },
      },
    ],
    grants: {
      ...PG_GRANTS,
      "pg-boss": { read: [storage], provide: [queue] },
      events: { read: [queue, eventLog], provide: [{ ...platformEvents, extensions: [eventLogAppended] }] },
      "automation-storage-postgres": { read: [storage, platformEvents], provide: store.manifest.provides },
      listener: { read: [subscription] },
    },
  });
  return kernel;
}

const fieldKey = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value ?? ""));

const transitionKey = (topic: string, payload: unknown): string => {
  const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  return JSON.stringify([topic, fieldKey(record.runId), fieldKey(record.status)]);
};

async function expectTransitions(seen: PlatformEvent[]) {
  const until = Date.now() + 6000;
  while (seen.length < 4 && Date.now() < until) await Bun.sleep(25);
  const sortEntries = (entries: readonly (readonly [string, unknown])[]) =>
    [...entries].sort(([ta, pa], [tb, pb]) => transitionKey(ta, pa).localeCompare(transitionKey(tb, pb)));
  assert.equal(seen.length, 4);
  assert.deepEqual(
    sortEntries(seen.map(({ topic, payload }) => [topic, payload] as const)),
    sortEntries([
      ["automation.run.started", { runId: "first", status: "running" }],
      ["automation.run.cancelled", { runId: "first", status: "cancelled" }],
      ["automation.run.started", { runId: "second", status: "running" }],
      ["automation.run.finished", { runId: "second", status: "completed" }],
    ]),
  );
}

void test(
  "the queued bus delivers committed run transitions and not cancellation requests",
  { timeout: 15000 },
  async () => {
    const workspaceId = crypto.randomUUID();
    const seen: PlatformEvent[] = [];
    const k = fixture(workspaceId, seen);
    const signal = NO_ABORT();
    const startedAt = new Date().toISOString();
    const run = {
      workspaceId,
      runId: "first",
      ruleId: "rule",
      ruleRevision: "1",
      name: "Example",
      status: "running",
      startedAt,
    } as const satisfies AutomationRun;
    try {
      await k.start();
      await k.use(automationStore, async (store) => {
        await store.createRun(run, signal);
        assert.equal(await store.cancelRunningRun(workspaceId, run.runId, signal), true);
        assert.equal((await store.getRun(workspaceId, run.runId, signal))?.status, "running");
        assert.equal(await store.finishRun({ ...run, status: "completed", finishedAt: startedAt }, signal), true);
        assert.equal((await store.getRun(workspaceId, run.runId, signal))?.status, "cancelled");
        const second = { ...run, runId: "second" };
        await store.createRun(second, signal);
        assert.equal(await store.finishRun({ ...second, status: "completed", finishedAt: startedAt }, signal), true);
        assert.equal(await store.finishRun({ ...second, status: "failed", finishedAt: startedAt }, signal), false);
        await store.createRun({ ...run, workspaceId: crypto.randomUUID() }, signal);
      });
      await expectTransitions(seen);
    } finally {
      await k.stop();
    }
  },
);
