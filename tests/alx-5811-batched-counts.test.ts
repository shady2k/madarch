import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCollectionCounts } from "../packages/contracts/ui/src/collection-counts.ts";
import { subscribeDomain } from "../plugins/interface/web/src/domain-events.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import type { PlatformEvents } from "../packages/contracts/queue/src/index.ts";

void test("loadCollectionCounts batches 54 collections into a single graph.counts call", async () => {
  const collections = Array.from({ length: 54 }, (_, i) => `type-${String(i)}.list`);
  const calls: Array<{ name: string; input: unknown }> = [];
  const counts = await loadCollectionCounts(
    {
      operations: [
        { name: "graph.counts", owner: "graph", description: "Counts" },
        { name: "graph.search", owner: "graph", description: "Search" },
        ...collections.map((name, i) => ({
          name,
          owner: `type-${String(i)}`,
          entityType: `type-${String(i)}`,
          description: name,
        })),
      ],
      invoke: (name, input) => {
        calls.push({ name, input });
        const payload = input as { collections: string[] };
        return Promise.resolve(Object.fromEntries(payload.collections.map((item, i) => [item, i + 1])));
      },
      signal: new AbortController().signal,
    },
    [...collections, "type-0.list"],
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.name, "graph.counts");
  assert.equal((calls[0]?.input as { collections: string[] }).collections.length, 54);
  assert.equal(counts.get("type-0.list"), 1);
  assert.equal(counts.get("type-53.list"), 54);
});

void test("loadCollectionCounts chunks above 256 collections and never falls back to graph.search", async () => {
  const collections = Array.from({ length: 300 }, (_, i) => `item-${String(i)}.list`);
  const calls: string[] = [];
  const counts = await loadCollectionCounts(
    {
      operations: [{ name: "graph.counts", owner: "graph", description: "Counts" }],
      invoke: (name, input) => {
        calls.push(name);
        const batch = (input as { collections: string[] }).collections;
        assert.ok(batch.length <= 256);
        return Promise.resolve({
          revision: "1",
          counts: Object.fromEntries(batch.map((item) => [item, 2])),
        });
      },
      signal: new AbortController().signal,
    },
    collections,
  );
  assert.deepEqual(calls, ["graph.counts", "graph.counts"]);
  assert.equal(counts.size, 300);
  assert.equal(counts.get("item-299.list"), 2);

  let searchCalled = false;
  const empty = await loadCollectionCounts(
    {
      operations: [
        { name: "graph.search", owner: "graph", description: "Search" },
        { name: "task.list", owner: "task", entityType: "task", description: "Tasks" },
      ],
      invoke: () => {
        searchCalled = true;
        return Promise.resolve({ total: 5 });
      },
      signal: new AbortController().signal,
    },
    ["task.list"],
  );
  assert.equal(searchCalled, false);
  assert.equal(empty.size, 0);
});

void test("subscribeDomain discovers internal collections via graph.types and batches graph.counts", async () => {
  const topic = "graph.committed";
  const version = "1.0.0";
  const bus: PlatformEvents = {
    listEvents: () => [{ topic, eventVersion: version, owner: "graph", triggerable: false, locales: {} }],
    emit: () => Promise.resolve(),
    stage: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  const calls: Array<{ name: string; input: unknown }> = [];
  const frames: unknown[] = [];
  const domain = subscribeDomain(
    {
      eventWorkspace: () => "ws-1",
      eventSource: () => bus,
      compileEventPayload: createContractValidator().compile,
      eventSubscriptions: [
        {
          owner: "catalog",
          extension: {
            slot: "event.subscription",
            id: topic,
            eventVersion: version,
            accessOperation: "graph.counts",
            countProjection: "graph.counts.live",
          },
        },
      ],
    },
    {
      list: () => [],
      describe: (name) => ({ name, owner: "graph", description: name }),
      describeAll: () => [
        { name: "graph.types", owner: "graph", description: "Types" },
        { name: "graph.counts", owner: "graph", description: "Counts" },
      ],
      invoke: (name, input) => {
        calls.push({ name, input });
        if (name === "graph.types") {
          return Promise.resolve({
            types: [
              { type: "task", entityKind: "work.task", collection: { label: "Tasks", space: "Work", columns: [] } },
              {
                type: "requirement",
                entityKind: "requirement",
                collection: { label: "Requirements", space: "Spec", columns: [] },
              },
            ],
          });
        }
        return Promise.resolve({
          revision: "42",
          counts: { "task.list": 3, "requirement.list": 7 },
        });
      },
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
  await new Promise<void>((resolve) => setImmediate(resolve));
  stop();
  assert.equal(calls.filter((c) => c.name === "graph.types").length, 1);
  assert.equal(calls.filter((c) => c.name === "graph.counts").length, 1);
  assert.deepEqual(calls.find((c) => c.name === "graph.counts")?.input, {
    collections: ["task.list", "requirement.list"],
    withRevision: true,
  });
  assert.deepEqual(frames, [
    {
      topic: "graph.counts.live",
      version,
      snapshot: true,
      payload: { revision: "42", counts: { "task.list": 3, "requirement.list": 7 } },
    },
  ]);
});

void test("subscribeDomain skips snapshot on transient graph.types failure and recovers on next event", async () => {
  const topic = "graph.committed";
  const version = "1.0.0";
  let onEvent: Parameters<PlatformEvents["subscribe"]>[1] | undefined;
  const bus: PlatformEvents = {
    listEvents: () => [{ topic, eventVersion: version, owner: "graph", triggerable: false, locales: {} }],
    emit: () => Promise.resolve(),
    stage: () => Promise.resolve(),
    subscribe: (_spec, handler) => {
      onEvent = handler;
      return () => {};
    },
  };
  let typesCalls = 0;
  let countsCalls = 0;
  const frames: unknown[] = [];
  const domain = subscribeDomain(
    {
      eventWorkspace: () => "ws-1",
      eventSource: () => bus,
      compileEventPayload: createContractValidator().compile,
      eventSubscriptions: [
        {
          owner: "catalog",
          extension: {
            slot: "event.subscription",
            id: topic,
            eventVersion: version,
            accessOperation: "graph.counts",
            countProjection: "graph.counts.live",
          },
        },
      ],
    },
    {
      list: () => [],
      describe: (name) => ({ name, owner: "graph", description: name }),
      describeAll: () => [
        { name: "graph.types", owner: "graph", description: "Types" },
        { name: "graph.counts", owner: "graph", description: "Counts" },
      ],
      invoke: (name) => {
        if (name === "graph.types") {
          typesCalls++;
          if (typesCalls === 1) return Promise.reject(new Error("transient discovery failure"));
          return Promise.resolve({
            types: [
              { type: "task", entityKind: "work.task", collection: { label: "Tasks", space: "Work", columns: [] } },
            ],
          });
        }
        countsCalls++;
        return Promise.resolve({ revision: "9", counts: { "task.list": 4 } });
      },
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
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(typesCalls, 1);
  assert.equal(countsCalls, 0);
  assert.equal(frames.length, 0);

  assert.ok(onEvent);
  await onEvent({ id: "evt-2", workspaceId: "ws-1", topic, version, payload: {} }, new AbortController().signal);
  await new Promise<void>((resolve) => setImmediate(resolve));
  stop();

  assert.equal(typesCalls, 2);
  assert.equal(countsCalls, 1);
  assert.deepEqual(frames, [
    {
      topic: "graph.counts.live",
      version,
      snapshot: true,
      payload: { revision: "9", counts: { "task.list": 4 } },
    },
  ]);
});
