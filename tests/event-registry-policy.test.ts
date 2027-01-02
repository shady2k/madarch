import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import {
  pairingRequested,
  pairingResolved,
  requestRejected,
  tokenRejected,
  tokensChanged,
} from "../packages/contracts/auth/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import type { Delivery, Queue } from "../packages/contracts/queue/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createPostgresAutomationStorage } from "../plugins/storage/automation/src/index.ts";
import { createPostgresOperationReceipts } from "../plugins/storage/operation-receipts/src/index.ts";
import { stageAutomationEvents } from "../plugins/storage/graph/src/automation-events.ts";
import { createWebhooks } from "../plugins/interface/webhooks/src/index.ts";
import { withAutostartStatus } from "../plugins/platform/automation-operations/src/rule-operations.ts";
import { dispatchTrigger, nextOccurrence, RUN } from "../plugins/platform/automation/src/triggers.ts";
import { startWorker } from "../plugins/platform/automation/src/worker.ts";
import type { AutomationRule, AutomationRun, AutomationStore } from "../packages/contracts/automation/src/index.ts";

const EXPECTED_GRAPH_TOPICS = [
  "entity.created",
  "entity.updated",
  "entity.deleted",
  "relation.created",
  "relation.updated",
  "relation.deleted",
  "graph.supported",
  "graph.revoked",
  "graph.batch.committed",
  "fill.chunk.completed",
];

function assertLocalizedEvent(event: (typeof GRAPH_EVENTS)[number]) {
  assert.equal(event.slot, "event");
  assert.ok(event.locales?.en?.title, `missing en title for ${event.id ?? "?"}`);
  assert.ok(event.locales.ru?.title, `missing ru title for ${event.id ?? "?"}`);
}

void test("system.graph declares localized domain and technical events; fill progress is not triggerable", () => {
  const plugin = createGraph();
  const declared = plugin.manifest.provides.flatMap((cap) => cap.extensions ?? []);
  assert.deepEqual(declared.map((e) => e.id).sort(), [...EXPECTED_GRAPH_TOPICS].sort());
  assert.equal(declared.length, GRAPH_EVENTS.length);
  for (const event of declared) assertLocalizedEvent(event);
  const relationUpdated = declared.find((e) => e.id === "relation.updated");
  assert.equal(relationUpdated?.locales?.ru?.title, "Порядок связей изменён");
  const fillProgress = declared.find((e) => e.id === "fill.chunk.completed");
  assert.equal(fillProgress?.triggerable, false);
});

void test("auth pairing events declare English and Russian titles", () => {
  for (const event of [pairingRequested, pairingResolved, tokensChanged, tokenRejected, requestRejected]) {
    assert.ok(event.locales.en.title, `missing en title for ${event.id}`);
    assert.ok(event.locales.ru.title, `missing ru title for ${event.id}`);
    assert.notEqual(event.locales.ru.title, event.locales.en.title, `untranslated ru title for ${event.id}`);
  }
});

void test("storage and webhooks plugins declare their emitted events in manifests", () => {
  const autoEvents = createPostgresAutomationStorage().manifest.provides.flatMap((c) => c.extensions ?? []);
  assert.ok(autoEvents.some((e) => e.slot === "event" && e.id === "automation.queued" && e.triggerable === false));

  const receiptEvents = createPostgresOperationReceipts().manifest.provides.flatMap((c) => c.extensions ?? []);
  assert.ok(receiptEvents.some((e) => e.slot === "event" && e.id === "operation.receipt" && e.triggerable === false));

  const webhookEvents = createWebhooks({
    routes: {},
    subscriptions: [],
    journal: true,
    workspaceEnabled: () => true,
  }).manifest.provides.flatMap((c) => c.extensions ?? []);
  assert.ok(webhookEvents.some((e) => e.slot === "event" && e.id === "webhook.received" && e.triggerable === false));
});

void test("withAutostartStatus preserves enabled=true and marks blocked when event is missing or non-triggerable", () => {
  const rule: AutomationRule = {
    workspaceId: "ws-1",
    ruleId: "rule-1",
    revision: "rev-1",
    principalId: "user-1",
    name: "On entity created",
    enabled: true,
    trigger: { topic: "entity.created" },
    operation: "task.list",
    permissions: [],
  };

  const active = withAutostartStatus(rule, () => [{ topic: "entity.created", triggerable: true }]);
  assert.equal(active.enabled, true);
  assert.equal(active.autostartBlocked, undefined);

  const missing = withAutostartStatus(rule, () => []);
  assert.equal(missing.enabled, true);
  assert.equal(missing.autostartBlocked, true);
  assert.match(missing.autostartBlockedReason ?? "", /not registered/i);

  const nonTriggerable = withAutostartStatus(rule, () => [{ topic: "entity.created", triggerable: false }]);
  assert.equal(nonTriggerable.enabled, true);
  assert.equal(nonTriggerable.autostartBlocked, true);
  assert.match(nonTriggerable.autostartBlockedReason ?? "", /not triggerable/i);
});

const evExt = (topic: string, title: string) => ({
  slot: "event",
  id: topic,
  triggerable: true,
  locales: { en: { title }, ru: { title } },
});

function makeFixturePlugin(
  svc: { name: string; version: string },
  version: string,
  topic: string,
  shouldFail: boolean,
  onSetup: () => void,
): Plugin {
  return {
    manifest: { id: "ev-fixture", version, requires: [], provides: [{ ...svc, extensions: [evExt(topic, topic)] }] },
    setup(ctx) {
      onSetup();
      if (shouldFail) throw new Error("setup failed");
      ctx.provide(svc, version);
    },
  };
}

void test("kernel.events() and manifests() stay empty until activation completes and preserve previous list on failed replace", async () => {
  const svc = { name: "ev-fixture", version: "1.0.0" };
  const observed = { manifests: -1, events: -1 };
  const holder: { kernel?: ReturnType<typeof createKernel> } = {};
  const snap = () => {
    observed.manifests = holder.kernel?.manifests().length ?? -1;
    observed.events = holder.kernel?.events().length ?? -1;
  };
  const kernel = createKernel({
    plugins: [makeFixturePlugin(svc, "0.1.0", "fixture.alpha", false, snap)],
    grants: { "ev-fixture": { provide: [{ ...svc, extensions: [evExt("fixture.alpha", "fixture.alpha")] }] } },
  });
  holder.kernel = kernel;
  assert.deepEqual(kernel.manifests(), []);
  assert.deepEqual(kernel.events(), []);
  await kernel.start();
  try {
    assert.deepEqual(observed, { manifests: 0, events: 0 });
    assert.deepEqual(
      kernel.events().map((e) => e.topic),
      ["fixture.alpha"],
    );
    await assert.rejects(kernel.replace(makeFixturePlugin(svc, "0.2.0", "fixture.alpha", true, snap)), /setup failed/);
    assert.equal(kernel.manifests()[0]?.version, "0.1.0");
    assert.deepEqual(
      kernel.events().map((e) => e.topic),
      ["fixture.alpha"],
    );
  } finally {
    await kernel.stop();
  }
  assert.deepEqual(kernel.manifests(), []);
  assert.deepEqual(kernel.events(), []);
});

void test("duplicate event topics across plugins fail kernel activation", async () => {
  const svcA = { name: "ev-a", version: "1.0.0" };
  const svcB = { name: "ev-b", version: "1.0.0" };
  const pluginA: Plugin = {
    manifest: {
      id: "ev-a",
      version: "0.1.0",
      requires: [],
      provides: [{ ...svcA, extensions: [evExt("shared.topic", "A")] }],
    },
    setup(ctx) {
      ctx.provide(svcA, "a");
    },
  };
  const pluginB: Plugin = {
    manifest: {
      id: "ev-b",
      version: "0.1.0",
      requires: [],
      provides: [{ ...svcB, extensions: [evExt("shared.topic", "B")] }],
    },
    setup(ctx) {
      ctx.provide(svcB, "b");
    },
  };
  const kernel = createKernel({
    plugins: [pluginA, pluginB],
    grants: {
      "ev-a": { provide: [{ ...svcA, extensions: [evExt("shared.topic", "A")] }] },
      "ev-b": { provide: [{ ...svcB, extensions: [evExt("shared.topic", "B")] }] },
    },
  });
  await assert.rejects(kernel.start(), /Duplicate event topic: shared\.topic/);
  assert.deepEqual(kernel.events(), []);
  await kernel.stop();
});

void test("stageAutomationEvents fails closed when registry is missing or topic is unregistered", async () => {
  const staged: Delivery[] = [];
  const broker: Queue = {
    enqueue: () => Promise.resolve(),
    stage: (_tx, items) => {
      staged.push(...items);
      return Promise.resolve();
    },
    consume: () => () => undefined,
  };
  const event = {
    id: "ev-1",
    workspaceId: "ws-1",
    topic: "entity.created",
    entityType: "task",
    occurredAt: "2026-12-24T12:00:00.000Z",
    payload: { kind: "node" },
  };
  assert.throws(() => stageAutomationEvents(broker, Symbol("tx"), [event]), /Event registry unavailable/);
  assert.throws(
    () => stageAutomationEvents(broker, Symbol("tx"), [event], () => false),
    /Unregistered event topic: entity\.created/,
  );
  assert.equal(staged.length, 0);
  await stageAutomationEvents(broker, Symbol("tx"), [event], (topic) => topic === "entity.created");
  assert.equal(staged.length, 2);
  staged.length = 0;
  await stageAutomationEvents(broker, Symbol("tx"), [{ ...event, translationChanged: false }], () => true);
  assert.deepEqual(
    staged.map((item) => item.subscriptionId),
    ["automation.event"],
  );
});

void test("translation staging honors node and batch hints without dropping automation deliveries", async () => {
  const staged: Delivery[] = [];
  const broker: Queue = {
    enqueue: () => Promise.resolve(),
    stage: (_tx, items) => {
      staged.push(...items);
      return Promise.resolve();
    },
    consume: () => () => undefined,
  };
  const base = { workspaceId: "ws", occurredAt: "2026-12-24T12:00:00.000Z" };
  const entity = { ...base, topic: "entity.created", entityType: "task" };
  const batch = { ...base, topic: "graph.batch.committed" };
  const target = { kind: "node", id: "a" };
  await stageAutomationEvents(
    broker,
    Symbol("tx"),
    [
      { ...entity, id: "a", payload: target, translationFields: ["title"] },
      { ...entity, id: "edge", payload: { kind: "edge" } },
      { ...entity, id: "scalar", payload: "node" },
      { ...batch, id: "disabled", payload: { hasTranslationTargets: false } },
      { ...batch, id: "default", payload: {} },
    ],
    () => true,
  );
  assert.deepEqual(
    staged.map((item) => item.event.id),
    ["a", "edge", "scalar", "disabled", "default", "a", "default"],
  );
  assert.deepEqual(staged[5]?.event.payload, { target, fields: ["title"] });
  assert.deepEqual(staged[6]?.event.payload, { target: {}, fields: [] });
});

function makeMockStore(
  rule: AutomationRule,
  queuedRun: AutomationRun,
  onFinish: (status: string, run: AutomationRun) => void,
) {
  const savedAt = "2026-12-24T12:00:00.000Z";
  const store: AutomationStore = {
    saveRule: () => Promise.resolve(true),
    getRule: () => Promise.resolve(rule),
    listRules: () => Promise.resolve([rule]),
    deleteRule: () => Promise.resolve(true),
    schedules: () => Promise.resolve([{ ...rule, savedAt }]),
    queueRun: () => Promise.resolve(true),
    createRun: () => Promise.resolve(),
    claimRun: () => Promise.resolve({ ...queuedRun, status: "running" }),
    getRun: () => Promise.resolve(queuedRun),
    listRuns: () => Promise.resolve([queuedRun]),
    appendProgress: () => Promise.resolve(true),
    listProgress: () => Promise.resolve([]),
    cancelQueuedRun: () => Promise.resolve(false),
    cancelRunningRun: () => Promise.resolve(false),
    finishRun: (run) => {
      onFinish(run.status, run);
      return Promise.resolve(true);
    },
  };
  return store;
}

function makeWorkerFixtures() {
  const rule: AutomationRule = {
    workspaceId: "ws-a",
    ruleId: "rule-1",
    revision: "rev-1",
    principalId: "user-1",
    name: "On created",
    enabled: true,
    trigger: { topic: "entity.created" },
    operation: "task.list",
    permissions: [],
  };
  const queuedRun: AutomationRun = {
    runId: "run-1",
    workspaceId: "ws-a",
    ruleId: "rule-1",
    ruleRevision: "rev-1",
    principalId: "user-1",
    name: "On created",
    startedAt: "2026-12-24T12:00:00.000Z",
    queuedAt: "2026-12-24T12:00:00.000Z",
    trigger: { kind: "event", topic: "entity.created", eventId: "ev-1" },
    status: "queued",
  };
  const enqueued: Delivery[] = [];
  let consumer: Parameters<Queue["consume"]>[1] | undefined;
  const broker: Queue = {
    enqueue: (items) => {
      enqueued.push(...items);
      return Promise.resolve();
    },
    stage: () => Promise.resolve(),
    consume: (_channel, handler) => {
      consumer = handler;
      return () => undefined;
    },
  };
  return { rule, queuedRun, enqueued, broker, getConsumer: () => consumer };
}

void test("scheduled delivery dispatch requires exactly the rule id and revision", async () => {
  const { rule, queuedRun, enqueued, broker } = makeWorkerFixtures();
  const scheduled = { ...rule, trigger: { cron: "0 9 * * *", timeZone: "UTC" } };
  const due = nextOccurrence(scheduled, "2026-12-24T00:00:00Z");
  assert.ok(due);
  const store = makeMockStore(scheduled, queuedRun, () => undefined);
  const runs: AutomationRun[] = [];
  store.queueRun = (run) => {
    runs.push(run);
    return Promise.resolve(true);
  };
  const dispatcher = { store, queue: broker };
  const signal = new AbortController().signal;
  await dispatchTrigger(
    dispatcher,
    { ...due, event: { ...due.event, payload: [rule.ruleId, rule.revision, "unexpected"] } },
    signal,
  );
  assert.equal(runs.length, 0);
  assert.equal(enqueued.length, 0);
  await dispatchTrigger(dispatcher, due, signal);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.trigger?.kind, "schedule");
  assert.equal(enqueued.length, 1);
});

const makeWorkerCtx = (signal: AbortSignal) => ({
  get: () => undefined,
  provide: () => () => undefined,
  effect: (fn: Parameters<import("../packages/plugin-api/src/index.ts").PluginContext["effect"]>[0]) => (
    void fn(),
    () => undefined
  ),
  log: { log: () => undefined },
  withSpan: <T>(_n: string, fn: () => T | Promise<T>) => Promise.resolve(fn()),
  signal,
});

void test("automation delivery and execution re-check event availability per workspace", async () => {
  const { rule, queuedRun, enqueued, broker, getConsumer } = makeWorkerFixtures();
  let finishedStatus: string | undefined;
  const store = makeMockStore(rule, queuedRun, (status) => (finishedStatus = status));
  const checkedWorkspaces: (string | undefined)[] = [];
  const eventAvailable = (_topic: string, ws?: string) => (checkedWorkspaces.push(ws), ws === "ws-b");
  const delivery: Delivery = {
    channel: "automation",
    subscriptionId: "automation.event",
    event: { id: "ev-1", workspaceId: "ws-a", topic: "entity.created", payload: { kind: "node" } },
  };
  const ac = new AbortController();
  const triggerBroker = { store, queue: broker, translations: true, eventAvailable };
  await dispatchTrigger(triggerBroker, delivery, ac.signal);
  await dispatchTrigger(triggerBroker, { ...delivery, subscriptionId: "translation.event" }, ac.signal);
  assert.equal(enqueued.length, 0);
  assert.deepEqual(checkedWorkspaces, ["ws-a", "ws-a"]);

  let executed = false;
  const scoped = { invoke: () => Promise.resolve({ outcome: "committed" }) } as never;
  const runJob: Delivery = {
    channel: "automation",
    subscriptionId: "automation.run",
    event: { id: "run-1", workspaceId: "ws-a", topic: "automation.run", payload: null },
  };
  startWorker(
    makeWorkerCtx(ac.signal),
    { store, queue: broker, eventAvailable },
    () => ((executed = true), Promise.resolve("completed")),
    scoped,
  );
  const consumer = getConsumer();
  assert.ok(consumer);
  await consumer(runJob, ac.signal, 0);
  ac.abort();
  assert.equal(executed, false);
  assert.equal(finishedStatus, "skipped");
});

void test("automation worker persists failure when progress cannot be written", async () => {
  const { rule, queuedRun, broker, getConsumer } = makeWorkerFixtures();
  let finished: AutomationRun | undefined;
  const store = {
    ...makeMockStore(rule, queuedRun, (_status, run) => {
      finished = run;
    }),
    appendProgress: () => Promise.resolve(false),
  };
  const ac = new AbortController();
  startWorker(
    makeWorkerCtx(ac.signal),
    { store, queue: broker },
    async (_rule, _run, _signal, report) => {
      await report({ at: queuedRun.startedAt, kind: "progress", value: null });
      return "completed";
    },
    {} as never,
  );
  const consumer = getConsumer();
  assert.ok(consumer);
  try {
    await consumer(
      {
        channel: "automation",
        subscriptionId: "automation.run",
        event: { id: queuedRun.runId, workspaceId: queuedRun.workspaceId, topic: "automation.run", payload: null },
      },
      ac.signal,
      0,
    );
    assert.equal(finished?.status, "failed");
    assert.equal(finished.error, "Automation progress was not persisted");
    assert.ok(finished.finishedAt);
  } finally {
    ac.abort();
  }
});

void test("worker records failed status and error message when execute throws", async () => {
  const { rule, queuedRun, broker, getConsumer } = makeWorkerFixtures();
  let finished: AutomationRun | undefined;
  const store = makeMockStore(rule, queuedRun, (_status, run) => {
    finished = run;
  });
  const ac = new AbortController();
  startWorker(
    makeWorkerCtx(ac.signal),
    { store, queue: broker },
    () => Promise.reject(new Error("source is required")),
    {
      invoke: () => Promise.reject(new Error("Unexpected scoped operation")),
    },
  );
  const consumer = getConsumer();
  assert.ok(consumer);
  try {
    await consumer(
      {
        channel: "automation",
        subscriptionId: RUN,
        event: { id: queuedRun.runId, workspaceId: queuedRun.workspaceId, topic: RUN, payload: null },
      },
      ac.signal,
      0,
    );
    assert.equal(finished?.status, "failed");
    assert.equal(finished.error, "source is required");
  } finally {
    ac.abort();
  }
});

void test("translation dispatch queues only changed fields accepted by eligibility", async () => {
  const { rule, queuedRun, enqueued, broker } = makeWorkerFixtures();
  const signal = new AbortController().signal;
  const target = { entityType: "example", id: "one" };
  const store = makeMockStore(rule, queuedRun, () => undefined);
  const dispatch = (fields: string[], languages: string[]) =>
    dispatchTrigger(
      {
        store,
        queue: broker,
        translations: true,
        translationLanguages: () => Promise.resolve(languages),
        translationEligible: (event, changed) => {
          assert.deepEqual(event.payload, target);
          return Promise.resolve(changed.includes("title"));
        },
      },
      {
        channel: "automation",
        subscriptionId: "translation.event",
        event: { id: "event", workspaceId: "ws-a", topic: "entity.updated", payload: { target, fields } },
      },
      signal,
    );
  await dispatch([], ["en"]);
  await dispatch(["status"], ["en"]);
  await dispatch(["title"], []);
  assert.equal(enqueued.length, 0);
  await dispatch(["title"], ["en"]);
  assert.equal(enqueued.length, 1);
  assert.deepEqual(enqueued[0]?.event.payload, target);
});

void test("deferred translation.run preserves sourceTopic and skips when revoked before execution", async () => {
  const { rule, queuedRun, enqueued, broker, getConsumer } = makeWorkerFixtures();
  const store = makeMockStore(rule, queuedRun, () => undefined);
  let allowed = true;
  const eventAvailable = (topic: string, ws?: string) => allowed && topic === "entity.created" && ws === "ws-a";
  const delivery: Delivery = {
    channel: "automation",
    subscriptionId: "translation.event",
    event: { id: "ev-tr-1", workspaceId: "ws-a", topic: "entity.created", payload: { kind: "node" } },
  };
  const ac = new AbortController();
  await dispatchTrigger({ store, queue: broker, translations: true, eventAvailable }, delivery, ac.signal);
  assert.equal(enqueued.length, 1);
  const queuedTranslation = enqueued[0];
  assert.ok(queuedTranslation);
  assert.equal(queuedTranslation.event.sourceTopic, "entity.created");

  allowed = false;
  let translated = false;
  const scoped = { invoke: () => Promise.resolve({ outcome: "committed" }) } as never;
  startWorker(
    makeWorkerCtx(ac.signal),
    { store, queue: broker, eventAvailable },
    undefined,
    scoped,
    () => ((translated = true), Promise.resolve("completed")),
  );
  const consumer = getConsumer();
  assert.ok(consumer);
  await consumer(queuedTranslation, ac.signal, 0);
  ac.abort();
  assert.equal(translated, false);
});
