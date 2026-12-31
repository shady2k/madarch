import assert from "node:assert/strict";
import { test } from "node:test";
import type { FillEntityIntent, FillProducer } from "../packages/contracts/fill/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { executeIntents, makeTracker } from "../plugins/platform/fill/src/executor.ts";
import { discoverKinds } from "../plugins/platform/fill/src/plan.ts";

const evidence = {
  source: "repo",
  path: "fixture.md",
  lineStart: 1,
  lineEnd: 1,
  commitSha: "abc123",
  digest: "content",
  verifiedAt: "2026-12-25T00:00:00.000Z",
};
const intent: FillEntityIntent = {
  intent: "entity",
  entityKind: "item",
  ref: "item-1",
  fields: { name: "fixture", summary: "updated" },
  evidence,
  validFrom: evidence.verifiedAt,
};
const producer: FillProducer = {
  id: "fixture",
  name: "Fixture",
  coverage: "full",
  produces: ["item"],
  run: () => Promise.resolve({ producerId: "fixture", commitSha: evidence.commitSha, intents: [intent] }),
};
const fragment = { field: "summary", id: "fragment-1", digest: "digest-1" };

function updateFixture(version: number | string, fragments: readonly (typeof fragment | null)[]) {
  const calls: string[] = [];
  const receipts = {
    "graph.types": { schema: { key: ["name"], grounding: { blocks: [{ field: "summary", kind: "field" }] } } },
    "graph.search": { items: [{ id: "existing" }] },
    "graph.show": { status: "found", fields: { version } },
    "graph.text": { fragments },
    "graph.write": { outcome: "committed", results: [{ id: "existing", status: "updated" }] },
  };
  const ops: Operations = {
    list: () => ["item.upsert", ...Object.keys(receipts)],
    describe: (name) =>
      name === "item.upsert"
        ? { name, entityKind: "item", permission: "graph.write", owner: "item", description: name }
        : undefined,
    invoke: (name) => {
      calls.push(name);
      return Promise.resolve(Object.entries(receipts).find(([operation]) => operation === name)?.[1]);
    },
  };
  const tracker = makeTracker(producer, "fixture", []);
  const state = {
    ops,
    catalog: discoverKinds(ops),
    schemas: new Map(),
    refToId: new Map(),
    committedByKind: new Map(),
    signal: new AbortController().signal,
  };
  return { calls, tracker, run: () => executeIntents(state, tracker, "run", [intent], []) };
}

void test("fill plans an update with a checked version and fragment preconditions", async () => {
  const fixture = updateFixture(1, [fragment]);
  await fixture.run();
  assert.deepEqual(fixture.calls, ["graph.types", "graph.search", "graph.show", "graph.text", "graph.write"]);
  assert.equal(fixture.tracker.nodesWritten, 1);
});

void test("fill rejects malformed update preconditions before invoking graph.write", async () => {
  const invalidVersion = updateFixture("1", [fragment]);
  await assert.rejects(invalidVersion.run, /Invalid fill record version/);
  assert.deepEqual(invalidVersion.calls, ["graph.types", "graph.search", "graph.show"]);
  const invalidFragment = updateFixture(1, [fragment, null]);
  await assert.rejects(invalidFragment.run, /Invalid fragment precondition/);
  assert.deepEqual(invalidFragment.calls, ["graph.types", "graph.search", "graph.show", "graph.text"]);
});
