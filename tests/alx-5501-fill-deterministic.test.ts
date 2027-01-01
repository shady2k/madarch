import { fixtureFillOperations } from "../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

function mockOps(kinds: readonly string[]): Operations {
  const descriptors = kinds.map(fixtureFillOperations);
  const schemas = new Set(descriptors.map(({ schema }) => schema.name));
  const names = descriptors.flatMap(({ schema, resolve, upsert }) => [schema.name, resolve.name, upsert.name]);
  return {
    list: () => names,
    describe: (name) => {
      const kind = name.replace(/\.(schema|resolve|upsert)$/, "");
      return kinds.includes(kind)
        ? { name, owner: kind, description: name, permission: "graph.write", entityKind: kind }
        : undefined;
    },
    invoke: (name) =>
      Promise.resolve(
        schemas.has(name) ? {} : { outcome: "committed", value: { entity: { id: "id-1" }, unchanged: false } },
      ),
  };
}
function detProducer(onRun: () => void): FillProducer {
  return {
    id: "det",
    name: "Det",
    coverage: "full",
    produces: ["kind.a"],
    run: () => {
      onRun();
      return Promise.resolve({ producerId: "det", commitSha: "sha1", intents: [] });
    },
  };
}
function agentProducer(): FillProducer {
  return {
    id: "agent",
    name: "Agent",
    coverage: "gaps",
    capabilities: ["ai"],
    requiresAi: true,
    produces: "*",
    run: () => Promise.reject(new Error("AI producer must not run in deterministic mode")),
  };
}

void test("deterministic mode excludes gap AI producers and reports uncovered kinds", async () => {
  let calls = 0;
  const count = () => {
    calls += 1;
  };
  const svc = createFillService({
    ops: mockOps(["kind.a", "kind.b"]),
    producers: [detProducer(count), agentProducer()],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const plan = await svc.planAsync([], "ws1", ["kind.a", "kind.b"]);
  assert.equal(plan.blockedByAi, undefined);
  assert.equal(
    plan.nodes.some((node) => node.requiresAi === true),
    false,
  );
  assert.ok(plan.nodes.some((node) => node.pluginId === "det" && node.kind === "kind.a"));
  assert.ok(plan.nodes.some((node) => node.kind === "kind.b" && node.status === "skipped"));
  assert.ok(plan.diagnostics.some((entry) => entry.code === "unsupported_kind" && entry.kind === "kind.b"));
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      producers: [],
      kinds: ["kind.a"],
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(rep.status, "completed");
  assert.equal(calls, 1);
});
