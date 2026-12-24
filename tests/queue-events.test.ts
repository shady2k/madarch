import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryQueue } from "../plugins/queue/pg-boss/src/index.ts";
import { createEventService, eventsFromManifest } from "../plugins/platform/events/src/index.ts";

const updatedDef = {
  topic: "updated",
  owner: "test-plugin",
  locales: { en: { title: "Updated" }, ru: { title: "Изменено" } },
  triggerable: true,
};

void test("the same event is delivered once per subscription, only in its workspace", async () => {
  const { queue, drain } = createMemoryQueue();
  const service = createEventService(queue);
  service.registerEvent(updatedDef);
  const seen: string[] = [];
  for (const workspaceId of ["alpha", "beta"]) {
    service.subscribe({ workspaceId, topic: "updated", id: "audit" }, (event) => {
      seen.push(event.workspaceId);
      return Promise.resolve();
    });
  }
  const event = { workspaceId: "alpha", topic: "updated", id: "event-1", payload: { status: "ready" } };
  await service.emit(event);
  await service.emit(event);
  await drain();
  assert.deepEqual(seen, ["alpha"]);
});

void test("fail-closed: unregistered topics are rejected on emit, stage, and subscribe", () => {
  const { queue } = createMemoryQueue();
  const service = createEventService(queue);
  const event = { workspaceId: "alpha", topic: "unknown.topic", id: "ev-1", payload: null };

  assert.throws(() => void service.emit(event), /Unregistered event topic: unknown\.topic/);
  assert.throws(() => void service.stage(Symbol("tx"), event), /Unregistered event topic: unknown\.topic/);
  assert.throws(
    () => service.subscribe({ workspaceId: "alpha", topic: "unknown.topic", id: "sub-1" }, () => Promise.resolve()),
    /Unregistered event topic: unknown\.topic/,
  );
  assert.deepEqual(service.listEvents(), []);
});

function captureQueue() {
  const { queue, drain } = createMemoryQueue();
  let consumer: Parameters<typeof queue.consume>[1] | undefined;
  const wrapped = {
    ...queue,
    consume: (channel: Parameters<typeof queue.consume>[0], handler: Parameters<typeof queue.consume>[1]) => {
      consumer = handler;
      return queue.consume(channel, handler);
    },
  };
  return { wrapped, drain, getConsumer: () => consumer };
}

void test("fail-closed: unloading a plugin unregisters its event and blocks queued delivery", async () => {
  const { wrapped, drain, getConsumer } = captureQueue();
  const service = createEventService(wrapped);
  const unregister = service.registerEvent(updatedDef);
  const delivered: string[] = [];
  service.subscribe({ workspaceId: "alpha", topic: "updated", id: "sub-1" }, (event) => {
    delivered.push(event.id);
    return Promise.resolve();
  });
  const queuedEvent = { workspaceId: "alpha", topic: "updated", id: "ev-queued", payload: null };
  await service.emit(queuedEvent);
  unregister();
  assert.deepEqual(service.listEvents(), []);
  await drain();
  assert.deepEqual(delivered, []);
  const consumer = getConsumer();
  assert.ok(consumer);
  await assert.rejects(
    () => consumer({ channel: "events", subscriptionId: "sub-1", event: queuedEvent }, new AbortController().signal, 0),
    /Unregistered event topic: updated/,
  );
});

void test("duplicate event registration throws and eventsFromManifest extracts declared events", () => {
  const { queue } = createMemoryQueue();
  const service = createEventService(queue);
  service.registerEvent(updatedDef);
  assert.throws(() => service.registerEvent(updatedDef), /Duplicate event topic: updated/);

  const extracted = eventsFromManifest({
    id: "sample",
    version: "1.0.0",
    requires: [],
    provides: [
      {
        name: "sample.svc",
        version: "1.0.0",
        extensions: [
          { slot: "entity", id: "Sample" },
          {
            slot: "event",
            id: "sample.created",
            description: "Sample created",
            triggerable: true,
            locales: { en: { title: "Sample created" }, ru: { title: "Пример создан" } },
          },
        ],
      },
    ],
  });
  const [first] = extracted;
  assert.ok(first);
  assert.equal(extracted.length, 1);
  assert.equal(first.topic, "sample.created");
  assert.equal(first.owner, "sample");
  assert.equal(first.triggerable, true);
  assert.equal(first.locales.ru?.title, "Пример создан");
});

void test("createEventService reads kernel eventRegistry directly without manual registerEvent", async () => {
  const { wrapped, drain, getConsumer } = captureQueue();
  let active = [updatedDef];
  const service = createEventService(wrapped, undefined, () => active);
  const delivered: string[] = [];
  service.subscribe({ workspaceId: "alpha", topic: "updated", id: "sub-reg" }, (event) => {
    delivered.push(event.id);
    return Promise.resolve();
  });
  assert.throws(() => service.registerEvent(updatedDef), /Duplicate event topic: updated/);
  const ev = { workspaceId: "alpha", topic: "updated", id: "ev-reg", payload: null };
  await service.emit(ev);
  await drain();
  assert.deepEqual(delivered, ["ev-reg"]);

  active = [];
  assert.deepEqual(service.listEvents(), []);
  const consumer = getConsumer();
  assert.ok(consumer);
  await assert.rejects(
    () => consumer({ channel: "events", subscriptionId: "sub-reg", event: ev }, new AbortController().signal, 0),
    /Unregistered event topic: updated/,
  );
});
