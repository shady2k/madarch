import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ai } from "../packages/contracts/ai/src/index.ts";
import type { FillEntityIntent, FillProducer, FillRelationIntent } from "../packages/contracts/fill/src/index.ts";
import { GRAPH_WRITE_LIMITS } from "../packages/contracts/graph/src/write-input.ts";
import type { Operations, OperationSchema } from "../packages/contracts/operations/src/index.ts";
import { writeSchema } from "../plugins/data/graph-operations/src/graph-operations.operation-schemas.ts";
import {
  assertGraphWriteBudget,
  GraphWriteLimitError,
  graphWriteLimit,
} from "../plugins/platform/fill/src/executor.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";
import { fixtureFillOperations } from "../test-support/fill-test-operations.ts";

const NOW = () => "2027-01-01T00:00:00.000Z";
const DIGEST = "a".repeat(64);

function makeEvidence(index: number) {
  return {
    sourceId: "src-1",
    source: "src",
    path: `file-${String(index)}.ts`,
    lineStart: 1,
    lineEnd: 2,
    commitSha: "sha1",
    digest: DIGEST,
    verifiedAt: NOW(),
  };
}

function makeEntity(index: number): FillEntityIntent {
  return {
    intent: "entity",
    ref: `e-${String(index)}`,
    entityKind: "kind.item",
    fields: { name: `Item ${String(index)}` },
    validFrom: NOW(),
    evidence: makeEvidence(index),
  };
}

function makeRelation(index: number): FillRelationIntent {
  return {
    intent: "relation",
    relationType: "links-to",
    fromRef: "e-0",
    fromKind: "kind.item",
    toRef: "e-1",
    toKind: "kind.item",
    validFrom: NOW(),
    evidence: makeEvidence(index),
  };
}

function createFixture(inputSchema: OperationSchema = writeSchema) {
  const itemOps = fixtureFillOperations("kind.item");
  const allowedOperations = [
    "graph.types",
    "graph.search",
    "graph.show",
    "graph.text",
    "graph.read",
    "graph.write",
    itemOps.schema.name,
    itemOps.resolve.name,
    itemOps.upsert.name,
    itemOps.link.name,
  ];
  const writeOperations = [itemOps.upsert.name, itemOps.link.name, "graph.write"];
  let writeCalls = 0;
  let lastWriteCount = 0;

  const ops: Operations = {
    list: () => allowedOperations,
    describe: (name) => {
      if (name === "graph.write") {
        return {
          name,
          owner: "graph",
          description: name,
          permission: "graph.write",
          inputSchema,
        };
      }
      if (name === itemOps.upsert.name) {
        return { name, entityKind: "kind.item", owner: "kind.item", description: name, permission: "graph.write" };
      }
      return undefined;
    },
    invoke: (name) => {
      if (name === "graph.types") {
        return Promise.resolve({
          schema: {
            kind: "kind.item",
            prefix: "kind.item",
            grounding: { blocks: [{ field: "name", kind: "field" }] },
            relations: { out: ["has-statement", "links-to"], in: ["links-to"] },
          },
        });
      }
      return Promise.resolve({ items: [], types: [] });
    },
  };

  const invoke: Operations["invoke"] = (name, input, signal) => {
    if (name !== "graph.write") return ops.invoke(name, input, signal);
    writeCalls += 1;
    const writes = (input as { writes: unknown[] }).writes;
    lastWriteCount = writes.length;
    return Promise.resolve({
      outcome: "committed",
      results: writes.map((_, idx) => ({ id: `w-${String(idx)}`, status: "created" })),
    });
  };

  const ai: Ai = {
    open: (req) =>
      Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 10 },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };

  const runPrincipal = {
    runId: "run-budget",
    workspaceId: "ws-1",
    principalId: "u-1",
    automationId: "auto-fill",
    expiresAt: "2099-01-01T00:00:00.000Z",
    allowedOperations,
    writeOperations,
  };

  return {
    ops,
    invoke,
    ai,
    runPrincipal,
    get writeCalls() {
      return writeCalls;
    },
    get lastWriteCount() {
      return lastWriteCount;
    },
  };
}

function makeAgentProducer(intents: Array<FillEntityIntent | FillRelationIntent>): FillProducer {
  return {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.item"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async () => ({
        task: { instructions: "fill", initialMessage: "{}" },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({ producerId: "agent", commitSha: "sha1", intents }),
      })),
  };
}

void test("graphWriteLimit reads the public maxItems advertised by graph.write", () => {
  const realFixture = createFixture(writeSchema);
  assert.equal(graphWriteLimit(realFixture.ops), GRAPH_WRITE_LIMITS.writes);

  const customSchema: OperationSchema = {
    anyOf: [{ type: "object", additionalProperties: false, properties: { writes: { type: "array", maxItems: 5 } } }],
  };
  const customFixture = createFixture(customSchema);
  assert.equal(graphWriteLimit(customFixture.ops), 5);
});

void test("assertGraphWriteBudget rejects with structured GraphWriteLimitError before commit", () => {
  const customSchema: OperationSchema = {
    anyOf: [{ type: "object", additionalProperties: false, properties: { writes: { type: "array", maxItems: 2 } } }],
  };
  const fixture = createFixture(customSchema);
  const entry = { action: { type: "kind.item", action: "create", input: {} } };

  assert.doesNotThrow(() => assertGraphWriteBudget(fixture.ops, [entry, entry]));
  assert.throws(
    () => assertGraphWriteBudget(fixture.ops, [entry, entry, entry]),
    (err: unknown) => {
      assert.ok(err instanceof GraphWriteLimitError);
      assert.equal(err.code, "graph_write_limit_exceeded");
      assert.equal(err.size, 3);
      assert.equal(err.limit, 2);
      assert.match(err.hint, /2/);
      assert.match(err.message, /3 > 2/);
      return true;
    },
  );
});

void test("AI fill commits an atomic batch of exactly 100 expanded actions including evidence", async () => {
  const fixture = createFixture(writeSchema);
  // 33 entities * (1 statement + 1 entity + 1 has-statement) = 99 actions
  // + 1 relation * (0 extra statement + 1 link) = 1 action -> total 100 actions.
  const intents: Array<FillEntityIntent | FillRelationIntent> = [
    ...Array.from({ length: 33 }, (_, i) => makeEntity(i)),
    makeRelation(99),
  ];
  let statementCalls = 0;
  const svc = createFillService({
    ai: fixture.ai,
    ops: fixture.ops,
    producers: [makeAgentProducer(intents)],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
    prepareStatement: (fact, label) => {
      statementCalls += 1;
      const isRelation = fact.text.includes('"intent":"relation"');
      return Promise.resolve({
        ref: `@local:${label}:statement`,
        writes: isRelation ? [] : [{ type: "statement", action: "create", label, input: { text: fact.text } }],
      });
    },
  });

  const report = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.item"],
      budget: { maxTokens: 1000, maxTurns: 10 },
    },
    new AbortController().signal,
    fixture.runPrincipal,
    fixture.invoke,
  );

  assert.equal(report.status, "completed");
  assert.equal(statementCalls, 34);
  assert.equal(fixture.writeCalls, 1);
  assert.equal(fixture.lastWriteCount, 100);
});

void test("AI fill rejects an atomic batch of 101 expanded actions before invoking graph.write", async () => {
  const fixture = createFixture(writeSchema);
  // 33 entities * (1 statement + 1 entity + 1 has-statement) = 99 actions
  // + 1 relation * (1 statement + 1 link) = 2 actions -> total 101 actions.
  const intents: Array<FillEntityIntent | FillRelationIntent> = [
    ...Array.from({ length: 33 }, (_, i) => makeEntity(i)),
    makeRelation(99),
  ];
  const svc = createFillService({
    ai: fixture.ai,
    ops: fixture.ops,
    producers: [makeAgentProducer(intents)],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
    prepareStatement: (fact, label) =>
      Promise.resolve({
        ref: `@local:${label}:statement`,
        writes: [{ type: "statement", action: "create", label, input: { text: fact.text } }],
      }),
  });

  const report = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.item"],
      budget: { maxTokens: 1000, maxTurns: 10 },
    },
    new AbortController().signal,
    fixture.runPrincipal,
    fixture.invoke,
  );

  assert.equal(report.status, "failed");
  assert.equal(fixture.writeCalls, 0, "graph.write must not be called when expanded actions exceed limit");
  assert.equal(report.nodesWritten, 0);
  assert.equal(report.edgesWritten, 0);
  const problem = report.problems.find((p) => p.message.includes("101"));
  assert.ok(problem, `expected structured limit problem, got: ${JSON.stringify(report.problems)}`);
  assert.match(problem.message, /101 > 100/);
  assert.match(problem.message, /Split the batch/i);
});
