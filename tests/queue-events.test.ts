import assert from "node:assert/strict";
import { test } from "node:test";
import {
  platformEvents,
  queue,
  type DeliveryHandler,
  type PlatformEvents,
} from "../packages/contracts/queue/src/index.ts";
import { eventLog, eventLogAppended } from "../packages/contracts/event-log/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createMemoryQueue } from "../plugins/queue/pg-boss/src/index.ts";
import { createEvents } from "../plugins/platform/events/src/index.ts";

const notification = { id: "event-1", workspaceId: "alpha", topic: "updated", payload: null };
const spec = { id: "audit", workspaceId: "alpha", topic: "updated" };
const signal = new AbortController().signal;
const ownership = { name: "fixture.owned", version: "1.0.0" };
const eventGrant = {
  ...ownership,
  extensions: [{ slot: "event", id: "updated", locales: { en: { title: "Updated" } } }],
};
const subscription = {
  ...platformEvents,
  extensions: [
    { slot: "event.subscription", id: "updated" },
    { slot: "event.subscription", id: "unknown" },
  ],
};
const noop = () => Promise.resolve();
const obs = (fn: (events: PlatformEvents) => void, declared = true): Plugin => ({
  manifest: { id: "subscriber", version: "0.1.0", requires: [declared ? subscription : platformEvents], provides: [] },
  setup(ctx) {
    const events = ctx.get(platformEvents);
    assert.ok(events);
    fn(events);
  },
});
function owner(fn: (events: PlatformEvents) => void, declared = true): Plugin {
  return {
    manifest: {
      id: "owner",
      version: "0.1.0",
      requires: [platformEvents],
      provides: [declared ? eventGrant : ownership],
    },
    setup(ctx) {
      const events = ctx.get(platformEvents);
      assert.ok(events);
      ctx.provide(ownership, true);
      fn(events);
    },
  };
}
function captureBroker() {
  const memory = createMemoryQueue();
  let handler: DeliveryHandler | undefined;
  const broker: Plugin = {
    manifest: { id: "memory-broker", version: "0.1.0", requires: [], provides: [queue] },
    setup(ctx) {
      ctx.provide(queue, {
        ...memory.queue,
        consume(channel, consume) {
          handler = consume;
          return memory.queue.consume(channel, consume);
        },
      });
    },
  };
  return {
    broker,
    drain: memory.drain,
    async deliver(topic = spec.topic, workspaceId = spec.workspaceId) {
      assert.ok(handler);
      await handler(
        { channel: "events", event: { ...notification, topic, workspaceId }, subscriptionId: spec.id },
        signal,
        0,
      );
    },
  };
}
function fixture(subscriber: Plugin) {
  const scopes: { owner?: PlatformEvents } = {};
  const captured = captureBroker();
  const registry: PlatformEvents["listEvents"] = () => kernel.events();
  const kernel = createKernel({
    plugins: [
      owner((events) => {
        scopes.owner = events;
      }),
      subscriber,
      createEvents({ eventRegistry: registry }),
      captured.broker,
    ],
    grants: {
      "memory-broker": { provide: [queue] },
      events: {
        read: [queue, eventLog],
        provide: [{ ...platformEvents, extensions: [eventLogAppended] }],
      },
      owner: { read: [platformEvents], provide: [eventGrant] },
      subscriber: { read: [platformEvents] },
    },
  });
  return {
    kernel,
    scopes,
    drain: () => captured.drain(),
    deliver: (topic?: string, workspaceId?: string) => captured.deliver(topic, workspaceId),
  };
}

void test("setup subscription stays inactive until publication; delivery deduplicates and stays in its workspace", async () => {
  const seen: string[] = [];
  const fx = fixture(
    obs((events) => {
      assert.deepEqual(events.listEvents(), []);
      events.subscribe(spec, (event) => {
        seen.push(event.workspaceId);
        return noop();
      });
    }),
  );
  try {
    await fx.kernel.start();
    const { owner: source } = fx.scopes;
    assert.ok(source);
    await source.emit(notification);
    await source.emit(notification);
    await fx.drain();
    await assert.rejects(fx.deliver(spec.topic, "beta"), /subscription not available/i);
    assert.deepEqual(seen, ["alpha"]);
  } finally {
    await fx.kernel.stop();
  }
});

void test("undeclared publication, subscription and delivery fail closed; host cannot mutate the catalog or broker", async () => {
  let subscriber: PlatformEvents | undefined;
  const fx = fixture(
    obs((events) => {
      subscriber = events;
    }, false),
  );
  try {
    await fx.kernel.start();
    const sink = subscriber;
    assert.ok(sink);
    const { owner: source } = fx.scopes;
    assert.ok(source);
    const unknown = { ...notification, topic: "unknown" };
    await assert.rejects(() => source.emit(unknown), /Unregistered event topic: unknown/);
    await assert.rejects(() => source.stage(Symbol(), unknown), /Unregistered event topic: unknown/);
    await assert.rejects(() => sink.emit(notification), /Event publication not declared/);
    await assert.rejects(() => sink.stage(Symbol(), notification), /Event publication not declared/);
    assert.throws(() => sink.subscribe(spec, noop), /Event subscription not declared/);
    assert.throws(() => sink.subscribe({ ...spec, topic: unknown.topic }, noop), /Unregistered event topic: unknown/);
    await assert.rejects(fx.deliver(unknown.topic), /Unregistered event topic: unknown/);
    await fx.kernel.use(platformEvents, async (host) => {
      assert.equal("registerEvent" in host, false);
      assert.deepEqual(host.listEvents(), fx.kernel.events());
      assert.throws(() => host.subscribe(spec, noop), /requires a declared plugin caller/);
      await assert.rejects(host.emit(notification), /requires a declared plugin caller/);
      await assert.rejects(host.stage(Symbol(), notification), /requires a declared plugin caller/);
    });
  } finally {
    await fx.kernel.stop();
  }
});

void test("successful replacement takes the stable subscription; failed replacement preserves it; removed topics revoke old publishers", async () => {
  const seen: string[] = [];
  const listener = (label: string) => () => {
    seen.push(label);
    return noop();
  };
  const fx = fixture(
    obs((events) => {
      events.subscribe(spec, listener("old"));
    }),
  );
  try {
    await fx.kernel.start();
    const { owner: old } = fx.scopes;
    assert.ok(old);
    const failed = obs((events) => {
      events.subscribe(spec, listener("failed"));
      throw new Error("failed candidate");
    });
    await assert.rejects(fx.kernel.replace(failed), /failed candidate/);
    await fx.deliver();
    const replacement = obs((events) => {
      events.subscribe(spec, listener("new"));
    });
    await fx.kernel.replace(replacement);
    await old.emit(notification);
    await fx.drain();
    assert.deepEqual(seen, ["old", "new"]);
    await fx.kernel.replace(owner(() => undefined, false));
    assert.deepEqual(
      fx.kernel.events().map(({ topic }) => topic),
      ["event.log.appended"],
    );
    await assert.rejects(old.emit(notification), /publisher is not active/);
    await assert.rejects(fx.deliver(), /Unregistered event topic: updated/);
  } finally {
    await fx.kernel.stop();
  }
});

function ephemeralFixture(seen: string[]) {
  let off: (() => void) | undefined;
  let capturedHandler: DeliveryHandler | undefined;
  const memory = createMemoryQueue();
  const broker: Plugin = {
    manifest: { id: "memory-broker", version: "0.1.0", requires: [], provides: [queue] },
    setup(ctx) {
      ctx.provide(queue, {
        ...memory.queue,
        consume(channel, consume) {
          capturedHandler = consume;
          return memory.queue.consume(channel, consume);
        },
      });
    },
  };
  const kernel = createKernel({
    plugins: [
      owner(() => undefined),
      obs((events) => {
        off = events.subscribe({ id: "sse:updated", workspaceId: "alpha", topic: "updated", ephemeral: true }, (ev) => {
          seen.push(ev.id);
          return noop();
        });
      }),
      createEvents({ eventRegistry: () => kernel.events(), compile: () => () => {} }),
      broker,
    ],
    grants: {
      "memory-broker": { provide: [queue] },
      events: { read: [queue, eventLog], provide: [{ ...platformEvents, extensions: [eventLogAppended] }] },
      owner: { read: [platformEvents], provide: [eventGrant] },
      subscriber: { read: [platformEvents] },
    },
  });
  return { kernel, off: () => off?.(), handler: () => capturedHandler };
}

void test("ephemeral subscription skips delivery cleanly when detached; durable subscription still rejects", async () => {
  const seen: string[] = [];
  const fx = ephemeralFixture(seen);
  try {
    await fx.kernel.start();
    const handler = fx.handler();
    assert.ok(handler);
    fx.off();
    await handler({ channel: "events", event: notification, subscriptionId: "ephemeral:sse:updated" }, signal, 0);
    await assert.rejects(
      handler({ channel: "events", event: notification, subscriptionId: "sse:updated" }, signal, 0),
      /Event subscription not available/,
    );
    assert.deepEqual(seen, []);
  } finally {
    await fx.kernel.stop();
  }
});

void test("legacy UUID subscription on event.log.appended skips cleanly when detached; durable ID still rejects", async () => {
  const seen: string[] = [];
  const fx = ephemeralFixture(seen);
  try {
    await fx.kernel.start();
    const handler = fx.handler();
    assert.ok(handler);
    const appendedEvent = {
      id: `event.log.appended:alpha:${crypto.randomUUID()}`,
      topic: "event.log.appended",
      version: "1.0.0",
      workspaceId: "alpha",
      payload: {},
    };
    await handler({ channel: "events", event: appendedEvent, subscriptionId: crypto.randomUUID() }, signal, 0);
    await assert.rejects(
      handler({ channel: "events", event: appendedEvent, subscriptionId: "durable-listener" }, signal, 0),
      /Event subscription not available/,
    );
    assert.deepEqual(seen, []);
  } finally {
    await fx.kernel.stop();
  }
});
