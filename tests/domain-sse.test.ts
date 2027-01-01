import { z } from "zod";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import type { PlatformEvents } from "../packages/contracts/queue/src/index.ts";
import { subscribeDomain, type DomainFrame } from "../plugins/interface/web/src/domain-events.ts";
import { createSseResponse } from "../plugins/interface/web/src/ui-sse.ts";

const domainHost = (topic: string, version: string) => ({
  eventWorkspace: () => "workspace",
  eventSubscriptions: [
    {
      owner: "page",
      extension: { slot: "event.subscription", id: topic, eventVersion: version, accessOperation: "run.list" },
    },
  ],
});

function eventBus(topic: string, version: string) {
  let emit: Parameters<PlatformEvents["subscribe"]>[1] | undefined;
  const bus: PlatformEvents = {
    listEvents: () => [{ topic, eventVersion: version, owner: "run", triggerable: false, locales: {} }],
    emit: () => Promise.resolve(),
    stage: () => Promise.resolve(),
    subscribe(spec, handler) {
      assert.equal(spec.workspaceId, "workspace");
      emit = handler;
      return () => {
        emit = undefined;
      };
    },
  };
  const send = (id: string) =>
    emit?.({ id, workspaceId: "workspace", topic, version, payload: id }, new AbortController().signal);
  return { bus, send, subscribed: () => emit !== undefined };
}

function fixture() {
  const topic = "run.changed";
  const version = "1.0.0";
  let allowed = true;
  let invalidate: (() => void) | undefined;
  const { bus, send, subscribed } = eventBus(topic, version);
  const ops: Operations = {
    list: () => [],
    invoke: () => Promise.resolve(null),
    describe: (name) => (allowed ? { name, owner: "run", description: "Read run" } : undefined),
  };
  const domain = subscribeDomain(
    {
      ...domainHost(topic, version),
      eventSource: () => bus,
      subscribeAccess: (fn) => {
        invalidate = fn;
        return () => {
          invalidate = undefined;
        };
      },
    },
    ops,
  );
  assert.ok(domain);
  return {
    domain,
    subscribed,
    send,
    deny: () => {
      allowed = false;
    },
    close: () => invalidate?.(),
    detached: () => !subscribed(),
  };
}

void test("domain SSE subscribes before ready, rechecks access and detaches on workspace change", async () => {
  const { domain, subscribed, send, deny, close, detached } = fixture();
  const stream = createSseResponse(
    new Request("http://localhost/api/ui/events"),
    {
      subscribe: () => () => {},
      readyEvent: () => {
        assert.ok(subscribed());
        return { changed: [], removed: [], revision: 0 };
      },
    },
    {},
    false,
    domain,
  );
  const reader = stream.body?.getReader();
  assert.ok(reader);
  const decode = new TextDecoder();
  assert.match(decode.decode((await reader.read()).value), /event: ready/);
  await send("visible");
  assert.match(decode.decode((await reader.read()).value), /visible/);
  deny();
  await send("hidden");
  close();
  assert.equal((await reader.read()).done, true);
  assert.ok(detached());
});

function collectionDescriptors() {
  return Array.from({ length: 257 }, (_, i) => ({
    name: `item-${String(i)}.list`,
    owner: "test",
    description: "Collection",
    collection: {} as NonNullable<ReturnType<Operations["describe"]>>["collection"] & {},
  }));
}

void test("managed count projection sends zero and the updated revision", async () => {
  const topic = "graph.committed";
  const version = "1.0.0";
  const { bus, send } = eventBus(topic, version);
  const base = domainHost(topic, version);
  const declared = base.eventSubscriptions[0];
  assert.ok(declared);
  const extension = { ...declared.extension, countProjection: "graph.counts.live" };
  const frames: DomainFrame[] = [];
  let count = 0;
  const domain = subscribeDomain(
    {
      ...base,
      eventSubscriptions: [{ owner: "page", extension }],
      eventSource: () => bus,
      compileEventPayload: createContractValidator().compile,
    },
    {
      list: () => [],
      describe: (name) => ({ name, owner: "test", description: "Count records" }),
      describeAll: collectionDescriptors,
      invoke: (_, input) => Promise.resolve(batchResult(batchInput.parse(input), count)),
    },
  );
  assert.ok(domain);
  const stop = domain(
    (frame) => {
      frames.push(frame);
    },
    () => assert.fail("stream closed"),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  count = 1;
  await send("commit");
  stop();
  assert.deepEqual(frames, [countFrame(0), countFrame(1)]);
});

function countFrame(n: number) {
  return {
    topic: "graph.counts.live",
    version: "1.0.0",
    snapshot: true,
    payload: { revision: String(n), counts: { "item.list": n } },
  };
}

const batchInput = z.object({ collections: z.string().array() });

function batchResult({ collections }: z.infer<typeof batchInput>, count: number) {
  assert.ok(collections.length <= 256);
  return { revision: String(count), counts: collections.includes("item-256.list") ? { "item.list": count } : {} };
}

function fanoutFixture(topic: string, version: string) {
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;
  const ephemeralFlags: Array<boolean | undefined> = [];
  let emit: Parameters<PlatformEvents["subscribe"]>[1] | undefined;
  const bus: PlatformEvents = {
    listEvents: () => [{ topic, eventVersion: version, owner: "fill", triggerable: false, locales: {} }],
    emit: () => Promise.resolve(),
    stage: () => Promise.resolve(),
    subscribe(spec, handler) {
      subscribeCalls++;
      ephemeralFlags.push(spec.ephemeral);
      emit = handler;
      return () => {
        unsubscribeCalls++;
        emit = undefined;
      };
    },
  };
  const ops: Operations = {
    list: () => [],
    invoke: () => Promise.resolve(null),
    describe: (name) => ({ name, owner: "fill", description: "Read fill" }),
  };
  const domain = subscribeDomain({ ...domainHost(topic, version), eventSource: () => bus }, ops);
  assert.ok(domain);
  return {
    domain,
    ephemeralFlags,
    subscribeCalls: () => subscribeCalls,
    unsubscribeCalls: () => unsubscribeCalls,
    emit: (payload: string) =>
      emit?.({ id: "e1", workspaceId: "workspace", topic, version, payload }, new AbortController().signal),
  };
}

void test("concurrent SSE clients share one ephemeral subscription and detach when the last closes", async () => {
  const fx = fanoutFixture("fill.changed", "1.0.0");
  const seenA: string[] = [];
  const seenB: string[] = [];
  const stopA = fx.domain(
    (frame) => seenA.push(z.string().parse(frame.payload)),
    () => assert.fail("A closed"),
  );
  const stopB = fx.domain(
    (frame) => seenB.push(z.string().parse(frame.payload)),
    () => assert.fail("B closed"),
  );
  assert.equal(fx.subscribeCalls(), 1);
  assert.deepEqual(fx.ephemeralFlags, [true]);
  await fx.emit("ok");
  assert.deepEqual(seenA, ["ok"]);
  assert.deepEqual(seenB, ["ok"]);
  stopA();
  assert.equal(fx.unsubscribeCalls(), 0);
  stopB();
  assert.equal(fx.unsubscribeCalls(), 1);
});

const FILL_EVENT = {
  topic: "fill.changed",
  eventVersion: "1.0.0",
  owner: "fill",
  locales: { en: { title: "Fill" } },
  triggerable: false,
} as const;
const FILL_SUB = {
  owner: "page.catalog",
  extension: { slot: "event.subscription", id: "fill.changed", eventVersion: "1.0.0", accessOperation: "op" },
} as const;

function wrappedBusHost() {
  let subscribeCalls = 0;
  let emit: Parameters<PlatformEvents["subscribe"]>[1] | undefined;
  const host: Parameters<typeof subscribeDomain>[0] = {
    eventWorkspace: () => "workspace",
    eventSource: () => ({
      listEvents: () => [FILL_EVENT],
      emit: () => Promise.resolve(),
      stage: () => Promise.resolve(),
      subscribe: (_sub, fn) => {
        if (++subscribeCalls > 1) throw new Error("Duplicate event subscription");
        emit = fn;
        return () => {};
      },
    }),
    eventSubscriptions: [FILL_SUB],
  };
  const ops: Operations = {
    list: () => [],
    invoke: () => Promise.reject(new Error("Unexpected operation")),
    describe: () => ({ name: "op", owner: "fill", description: "Read fill" }),
  };
  return {
    host,
    ops,
    subscribeCalls: () => subscribeCalls,
    emit: () =>
      emit?.(
        { id: "e1", workspaceId: "workspace", topic: "fill.changed", version: "1.0.0", payload: {} },
        new AbortController().signal,
      ),
  };
}

void test("concurrent SSE clients share one subscription even when eventSource returns a new wrapper per call", async () => {
  const fx = wrappedBusHost();
  const domainA = subscribeDomain(fx.host, fx.ops);
  const domainB = subscribeDomain(fx.host, fx.ops);
  assert.ok(domainA && domainB);
  const seenA: DomainFrame[] = [];
  const seenB: DomainFrame[] = [];
  const stopA = domainA(
    (frame) => seenA.push(frame),
    () => assert.fail("A closed"),
  );
  const stopB = domainB(
    (frame) => seenB.push(frame),
    () => assert.fail("B closed"),
  );
  assert.equal(fx.subscribeCalls(), 1);
  await fx.emit();
  assert.equal(seenA.length, 1);
  assert.equal(seenB.length, 1);
  stopA();
  stopB();
});
