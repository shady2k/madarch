import assert from "node:assert/strict";
import { test } from "node:test";
import {
  automationStore,
  type AutomationRun,
  type AutomationStore,
} from "../../packages/contracts/automation/src/index.ts";
import {
  platformEvents,
  queue,
  type PlatformEvent,
  type PlatformEvents,
} from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { eventLog, eventLogAppended } from "../../packages/contracts/event-log/src/index.ts";
import type { Operations } from "../../packages/contracts/operations/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { subscribeDomain } from "../../plugins/interface/web/src/domain-events.ts";
import { createSseResponse } from "../../plugins/interface/web/src/ui-sse.ts";
import { createContractValidator } from "../../plugins/platform/contract-validator/src/index.ts";
import { createEvents } from "../../plugins/platform/events/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { connectBroker } from "../../plugins/queue/pg-boss/src/postgres.ts";
import { createPostgresAutomationStorage } from "../../plugins/storage/automation/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL } from "./pg-helpers.ts";

const topics = [
  "automation.run.started",
  "automation.run.progress",
  "automation.run.finished",
  "automation.run.cancelled",
];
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

function parseSseFrames(raw: string): { event: string; data: Record<string, unknown> }[] {
  return raw.split("\n\n").flatMap((chunk) => {
    const event = chunk
      .split("\n")
      .find((line) => line.startsWith("event: "))
      ?.slice(7);
    const data = chunk
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice(6);
    if (!event || !data) return [];
    return [{ event, data: JSON.parse(data) as Record<string, unknown> }];
  });
}

function createSseProbe(workspaceId: string, relayEnabled = true) {
  const store = createPostgresAutomationStorage(true);
  const compile = createContractValidator().compile;
  const extensions = topics.map((id) => ({
    slot: "event.subscription" as const,
    id,
    eventVersion: version,
    accessOperation: "automation.run.list",
  }));
  const subscription = { ...platformEvents, extensions };
  let bus: PlatformEvents | undefined;
  let relayOnce: ((signal: AbortSignal) => Promise<unknown>) | undefined;
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: PG_URL }),
      createPgBossQueue(relayEnabled),
      createEvents({ eventRegistry: () => kernel.events(), compile }),
      store,
      {
        manifest: { id: "web-sse-probe", version, requires: [subscription, storage], provides: [] },
        setup(ctx) {
          bus = ctx.get(platformEvents);
          assert.ok(bus);
          const broker = connectBroker(ctx);
          relayOnce = (signal) => broker.relay(signal);
        },
      },
    ],
    grants: {
      ...PG_GRANTS,
      "pg-boss": { read: [storage], provide: [queue] },
      events: { read: [queue, eventLog], provide: [{ ...platformEvents, extensions: [eventLogAppended] }] },
      "automation-storage-postgres": { read: [storage, platformEvents], provide: store.manifest.provides },
      "web-sse-probe": { read: [subscription, storage] },
    },
  });
  return { kernel, compile, extensions, workspaceId, getBus: () => bus, relayOnce: () => relayOnce };
}

function startSseReader(probe: ReturnType<typeof createSseProbe>, signal: AbortSignal) {
  const frames: { topic: string; payload: unknown }[] = [];
  const ops = {
    list: () => ["automation.run.list"],
    describe: (name: string) =>
      name === "automation.run.list" ? { name, owner: "test", description: "list" } : undefined,
    invoke: () => Promise.resolve({}),
  } as unknown as Operations;
  const bus = probe.getBus();
  assert.ok(bus);
  const domain = subscribeDomain(
    {
      compileEventPayload: probe.compile,
      eventWorkspace: () => probe.workspaceId,
      eventSource: () => bus,
      eventSubscriptions: probe.extensions.map((extension) => ({ owner: "page.automations", extension })),
    },
    ops,
  );
  assert.ok(domain);
  const response = createSseResponse(
    new Request("http://127.0.0.1/api/ui/events?host=2", { signal }),
    { readyEvent: () => ({ revision: 1, changed: [], removed: [] }), subscribe: () => () => undefined },
    {},
    false,
    domain,
  );
  const reader = response.body?.getReader();
  assert.ok(reader);
  const dec = new TextDecoder();
  void readFrames(reader, dec, frames);
  return frames;
}

async function readFrames(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  dec: TextDecoder,
  frames: { topic: string; payload: unknown }[],
) {
  let buffer = "";
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    buffer += dec.decode(chunk.value, { stream: true });
    const end = buffer.lastIndexOf("\n\n");
    if (end === -1) continue;
    for (const frame of parseSseFrames(buffer.slice(0, end))) {
      if (frame.event === "domain-event") frames.push({ topic: String(frame.data.topic), payload: frame.data.payload });
    }
    buffer = buffer.slice(end + 2);
  }
}

async function emitRunLifecycle(api: AutomationStore, workspaceId: string, startedAt: string, signal: AbortSignal) {
  const run = {
    workspaceId,
    runId: "sse-run-1",
    ruleId: "rule",
    ruleRevision: "1",
    name: "SSE example",
    status: "running",
    startedAt,
  } as const satisfies AutomationRun;
  await api.createRun(run, signal);
  await api.appendProgress(
    workspaceId,
    run.runId,
    { sequence: 1, at: startedAt, kind: "progress", value: { phase: "executing" } },
    signal,
  );
  assert.equal(await api.finishRun({ ...run, status: "completed", finishedAt: startedAt }, signal), true);
  await api.saveRule(
    {
      workspaceId,
      ruleId: "rule-cancel",
      revision: "1",
      name: "Cancel test",
      enabled: true,
      operation: "fill.run",
      input: {},
      permissions: [],
      principalId: "owner",
      trigger: { manual: true },
    },
    null,
    signal,
  );
  const cancelled = { ...run, runId: "sse-run-2", ruleId: "rule-cancel", status: "queued" } as const;
  assert.equal(await api.queueRun(cancelled, () => Promise.resolve(), signal), true);
  assert.equal(await api.cancelQueuedRun(workspaceId, cancelled.runId, startedAt, signal), true);
}

void test("automation.run.* transitions and progress stream to web SSE subscribers", { timeout: 15000 }, async () => {
  const workspaceId = crypto.randomUUID();
  const probe = createSseProbe(workspaceId);
  const ac = new AbortController();
  const signal = NO_ABORT();
  try {
    await probe.kernel.start();
    const frames = startSseReader(probe, ac.signal);
    await probe.kernel.use(automationStore, (api) =>
      emitRunLifecycle(api, workspaceId, new Date().toISOString(), signal),
    );
    const until = Date.now() + 6000;
    while (frames.length < 4 && Date.now() < until) await Bun.sleep(25);
    const topicsSeen = new Set(frames.map((frame) => frame.topic));
    for (const expected of topics) assert.ok(topicsSeen.has(expected), `Missing SSE frame for ${expected}`);
  } finally {
    ac.abort();
    await probe.kernel.stop();
  }
});

async function emitBatchRuns(api: AutomationStore, workspaceId: string, startedAt: string, signal: AbortSignal) {
  for (const runId of ["batch-run-a", "batch-run-b"]) {
    const run = {
      workspaceId,
      runId,
      ruleId: "rule",
      ruleRevision: "1",
      name: `Batch ${runId}`,
      status: "running",
      startedAt,
    } as const satisfies AutomationRun;
    await api.createRun(run, signal);
    await api.appendProgress(
      workspaceId,
      runId,
      { sequence: 1, at: startedAt, kind: "progress", value: { phase: "executing" } },
      signal,
    );
    assert.equal(await api.finishRun({ ...run, status: "completed", finishedAt: startedAt }, signal), true);
  }
}

void test(
  "two runs finishing in the same relay batch both deliver started, progress, and finished over SSE",
  { timeout: 15000 },
  async () => {
    const workspaceId = crypto.randomUUID();
    const probe = createSseProbe(workspaceId, false);
    const ac = new AbortController();
    const signal = NO_ABORT();
    try {
      await probe.kernel.start();
      const frames = startSseReader(probe, ac.signal);
      await probe.kernel.use(automationStore, (api) =>
        emitBatchRuns(api, workspaceId, new Date().toISOString(), signal),
      );
      const relay = probe.relayOnce();
      assert.ok(relay);
      await relay(signal);
      const until = Date.now() + 6000;
      while (frames.length < 6 && Date.now() < until) await Bun.sleep(25);
      for (const topic of ["automation.run.started", "automation.run.progress", "automation.run.finished"]) {
        const ids = new Set(
          frames.filter((f) => f.topic === topic).map((f) => (f.payload as { runId?: unknown }).runId),
        );
        assert.ok(ids.has("batch-run-a"), `Missing ${topic} for batch-run-a: ${JSON.stringify([...ids])}`);
        assert.ok(ids.has("batch-run-b"), `Missing ${topic} for batch-run-b: ${JSON.stringify([...ids])}`);
      }
    } finally {
      ac.abort();
      await probe.kernel.stop();
    }
  },
);
