import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { Ai } from "../packages/contracts/ai/src/index.ts";
import type { FillAgentSessionInput, FillPlanEvent, FillProducer } from "../packages/contracts/fill/src/index.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import type { PlatformEvent, PlatformEvents } from "../packages/contracts/queue/src/index.ts";
import type { Storage } from "../packages/contracts/storage/src/index.ts";
import { fixtureFillOperations } from "../test-support/fill-test-operations.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { buildDagPlan, splitIntents, zeroCounters } from "../packages/fill-plan/src/index.ts";
import { persistedProgress } from "../plugins/storage/automation/src/run-events.ts";
import { executeIntents, makeTracker } from "../plugins/platform/fill/src/executor.ts";
import { discoverKinds } from "../plugins/platform/fill/src/plan.ts";
import { assertAiMutationAllowed, createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

const kindA = fixtureFillOperations("kind.a");

const kindB = fixtureFillOperations("kind.b");

const kindC = fixtureFillOperations("kind.c");

const kindD = fixtureFillOperations("kind.d");

const kindX = fixtureFillOperations("kind.x");

const kindY = fixtureFillOperations("kind.y");

const itemOps = fixtureFillOperations("item");

const ev = {
  source: "repo",
  path: "a.md",
  lineStart: 1,
  lineEnd: 1,
  commitSha: "abc123",
  digest: "d1",
  verifiedAt: "2026-12-25T00:00:00.000Z",
};

function mockOps(schemas: Record<string, GraphRow>) {
  const owners = new Map<string, string>();
  const schemaReplies = new Map<string, GraphRow>();
  const resolveNames = new Set<string>();
  const upsertOwners = new Map<string, string>();
  for (const [kind, schema] of Object.entries(schemas)) {
    const ops = fixtureFillOperations(kind);
    for (const operation of [ops.upsert, ops.schema, ops.resolve]) owners.set(operation.name, kind);
    schemaReplies.set(ops.schema.name, schema);
    resolveNames.add(ops.resolve.name);
    upsertOwners.set(ops.upsert.name, kind);
  }
  const api: Operations = {
    list: () => [...owners.keys()],
    describe: (name) => {
      const owner = owners.get(name);
      return owner ? { name, owner, description: name, permission: "graph.write", entityKind: owner } : undefined;
    },
    invoke: (name) => {
      const schema = schemaReplies.get(name);
      if (schema) return Promise.resolve(schema);
      if (resolveNames.has(name)) return Promise.resolve({});
      return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-1" }, unchanged: false } });
    },
  };
  return Object.assign(api, { upsertOwners, schemaReplies });
}

void test("DAG planner detects cycle, unknown dependency, and coverage conflict", () => {
  const a: FillProducer = {
    id: "p-a",
    name: "A",
    coverage: "full",
    produces: ["kind.a"],
    dependsOn: ["p-b"],
    run: () => Promise.resolve({ producerId: "p-a", commitSha: "1", intents: [] }),
  };
  const b: FillProducer = {
    id: "p-b",
    name: "B",
    coverage: "full",
    produces: ["kind.b"],
    dependsOn: ["p-a", "missing-dep"],
    run: () => Promise.resolve({ producerId: "p-b", commitSha: "1", intents: [] }),
  };
  const dup: FillProducer = {
    id: "p-c",
    name: "C",
    coverage: "full",
    produces: ["kind.a"],
    run: () => Promise.resolve({ producerId: "p-c", commitSha: "1", intents: [] }),
  };
  const plan = buildDagPlan([a, b, dup], new Set(["kind.a", "kind.b"]));
  const codes = new Set(plan.diagnostics.map((d) => d.code));
  assert.ok(codes.has("cycle"), "expected cycle diagnostic");
  assert.ok(
    codes.has("unknown_dependency"),
    "expected unknown_dependency diagnostic, got: " + JSON.stringify(plan.diagnostics),
  );
  assert.ok(codes.has("coverage_conflict"), "expected coverage_conflict diagnostic");
  const cycle = plan.diagnostics.find((d) => d.code === "cycle");
  assert.ok(cycle?.chain && cycle.chain.length >= 2);
});

void test("AI-first: mixed plan rejected before any producer or write when AI is not configured", async () => {
  let calls = 0;
  const det: FillProducer = {
    id: "det",
    name: "Extractor",
    coverage: "full",
    produces: ["kind.a"],
    capabilities: ["snapshot"],
    run: () => {
      calls += 1;
      return Promise.resolve({
        producerId: "det",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "r1",
            entityKind: "kind.a",
            fields: { name: "x" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const aiProd: FillProducer = {
    id: "ai-step",
    name: "AI Step",
    coverage: "full",
    produces: ["kind.b"],
    capabilities: ["ai"],
    requiresAi: true,
    run: () => {
      calls += 1;
      return Promise.resolve({ producerId: "ai-step", commitSha: "sha1", intents: [] });
    },
  };
  const events: FillPlanEvent[] = [];
  const svc = createFillService({
    ops: mockOps({ "kind.a": {}, "kind.b": {} }),
    producers: [det, aiProd],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
    onProgress: (_r, e) => {
      events.push(e);
      return Promise.resolve();
    },
  });
  const plan = svc.plan(undefined, "ws1");
  assert.ok(plan.blockedByAi);
  assert.deepEqual(plan.blockedByAi.nodeIds, ["ai-step:kind.b:default"]);
  assert.match(plan.blockedByAi.message, /ai-step:kind\.b:default/);
  assert.match(plan.blockedByAi.message, /CLI\/MCP/);
  await assert.rejects(
    () =>
      svc.run(
        { source: { kind: "directory", path: "/tmp" }, scope: { graphId: "ws1", subject: "u1", revision: "1" } },
        new AbortController().signal,
      ),
    /CLI\/MCP/,
  );
  assert.equal(calls, 0, "no producer may run when AI is required but unconfigured");
  assert.equal(events[0]?.type, "plan.initialized");

  // Non-AI-only plan in the same workspace runs cleanly without AI configured
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      producers: ["det"],
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(rep.status, "completed");
  assert.equal(calls, 1);
});

void test("DAG executes independent nodes in parallel while dependent child waits for parent", async () => {
  const timeline: string[] = [];
  let releaseParent!: () => void;
  const parentGate = new Promise<void>((resolve) => {
    releaseParent = resolve;
  });
  const parent: FillProducer = {
    id: "parent",
    name: "Parent",
    coverage: "full",
    produces: ["kind.owner"],
    run: async () => {
      timeline.push("parent:start");
      await parentGate;
      timeline.push("parent:end");
      return { producerId: "parent", commitSha: "sha1", intents: [] };
    },
  };
  const indep: FillProducer = {
    id: "indep",
    name: "Independent",
    coverage: "full",
    produces: ["kind.indep"],
    run: () => {
      timeline.push("indep:start");
      releaseParent();
      return Promise.resolve({ producerId: "indep", commitSha: "sha1", intents: [] });
    },
  };
  const child: FillProducer = {
    id: "child",
    name: "Child",
    coverage: "full",
    produces: ["kind.child"],
    run: () => {
      timeline.push("child:start");
      return Promise.resolve({ producerId: "child", commitSha: "sha1", intents: [] });
    },
  };
  const events: FillPlanEvent[] = [];
  const svc = createFillService({
    ops: mockOps({
      "kind.owner": {},
      "kind.indep": {},
      "kind.child": {
        keyEdge: { relationType: "owned-by", target: "kind.owner", optional: false },
        dag: { root: false, dependencies: [{ targets: ["kind.owner"], requiredForFillOnly: false }] },
      },
    }),
    producers: [parent, indep, child],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
    onProgress: (_r, e) => {
      events.push(e);
      return Promise.resolve();
    },
  });
  const rep = await svc.run(
    { source: { kind: "directory", path: "/tmp" }, scope: { graphId: "ws1", subject: "u1", revision: "1" } },
    new AbortController().signal,
  );
  assert.equal(rep.status, "completed");
  assert.ok(
    timeline.indexOf("indep:start") < timeline.indexOf("parent:end"),
    "independent node must start before parent finishes",
  );
  assert.ok(timeline.indexOf("parent:end") < timeline.indexOf("child:start"), "child must wait for parent");
  assert.ok(events.some((e) => e.type === "plan.initialized"));
  assert.ok(events.some((e) => e.type === "node.updated" && e.node.status === "done"));
});

void test("Parent failure skips dependent child without cancelling independent branch", async () => {
  const parent: FillProducer = {
    id: "parent",
    name: "Parent",
    coverage: "full",
    produces: ["kind.owner"],
    run: () => Promise.reject(new Error("boom")),
  };
  const child: FillProducer = {
    id: "child",
    name: "Child",
    coverage: "full",
    produces: ["kind.child"],
    run: () => Promise.resolve({ producerId: "child", commitSha: "sha1", intents: [] }),
  };
  const indep: FillProducer = {
    id: "indep",
    name: "Indep",
    coverage: "full",
    produces: ["kind.indep"],
    run: () => Promise.resolve({ producerId: "indep", commitSha: "sha1", intents: [] }),
  };
  const svc = createFillService({
    ops: mockOps({
      "kind.owner": {},
      "kind.indep": {},
      "kind.child": {
        keyEdge: { relationType: "owned-by", target: "kind.owner", optional: false },
        dag: { root: false, dependencies: [{ targets: ["kind.owner"], requiredForFillOnly: false }] },
      },
    }),
    producers: [parent, child, indep],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    { source: { kind: "directory", path: "/tmp" }, scope: { graphId: "ws1", subject: "u1", revision: "1" } },
    new AbortController().signal,
  );
  const byId = new Map((rep.nodes ?? []).map((n) => [n.pluginId, n]));
  assert.equal(byId.get("parent")?.status, "failed");
  assert.equal(byId.get("child")?.status, "skipped");
  assert.equal(byId.get("child")?.skipReason, "dependency_unavailable");
  assert.equal(byId.get("indep")?.status, "done");
});

void test("Dynamic plan mutation guard rejects first-time AI node in run started without AI", () => {
  assert.throws(
    () =>
      assertAiMutationAllowed(false, {
        id: "agent:x:source",
        title: "AI X",
        kind: "x",
        unit: "source",
        pluginId: "agent",
        pluginName: "Agent",
        dependsOn: [],
        reason: "gap",
        status: "pending",
        requiresAi: true,
        counters: zeroCounters(),
      }),
    /started without AI/,
  );
});

void test("Structural gate: no tierOf, FillMode, or producer mode split in fill packages", () => {
  const dirs = ["packages/contracts/fill/src", "packages/fill-plan/src", "plugins/platform/fill/src", "plugins/fill"];
  const banned = [/\btierOf\b/, /\bFillMode\b/, /\bmode:\s*["'](deterministic|agent)["']/];
  const violations: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) {
        const txt = fs.readFileSync(full, "utf8");
        for (const re of banned) if (re.test(txt)) violations.push(`${full}: ${re}`);
      }
    }
  };
  for (const d of dirs) walk(d);
  assert.deepEqual(violations, []);
});

void test("Single producer covering independent A and dependent B executes per DAG node with isolated counters", async () => {
  const timeline: string[] = [];
  const writtenKinds: string[] = [];
  let releaseOwner!: () => void;
  const ownerGate = new Promise<void>((resolve) => {
    releaseOwner = resolve;
  });
  const ownerProd: FillProducer = {
    id: "owner-p",
    name: "Owner",
    coverage: "full",
    produces: ["kind.owner"],
    run: async () => {
      timeline.push("owner:start");
      await ownerGate;
      timeline.push("owner:end");
      return {
        producerId: "owner-p",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity" as const,
            ref: "owner-1",
            entityKind: "kind.owner",
            fields: { name: "owner" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      };
    },
  };
  let multiRunCalls = 0;
  const multiProd: FillProducer = {
    id: "multi",
    name: "Multi",
    coverage: "full",
    produces: ["kind.a", "kind.b"],
    run: (_input, ctx) => {
      multiRunCalls += 1;
      const kinds = [...(ctx.availableKinds ?? [])].sort();
      timeline.push(`multi:${kinds.join(",")}`);
      return Promise.resolve({
        producerId: "multi",
        commitSha: "sha1",
        intents: kinds.map((k) => ({
          intent: "entity" as const,
          ref: `ref-${k}`,
          entityKind: k,
          fields: { name: k },
          ...(k === "kind.b" ? { ownerRef: "owner-1", ownerKind: "kind.owner", ownerWhere: { name: "owner" } } : {}),
          evidence: ev,
          validFrom: ev.verifiedAt,
        })),
      });
    },
  };
  const base = mockOps({
    "kind.owner": {},
    "kind.a": {},
    "kind.b": {
      keyEdge: { relationType: "owned-by", target: "kind.owner", optional: false },
      dag: { root: false, dependencies: [{ targets: ["kind.owner"], requiredForFillOnly: false }] },
    },
  });
  const ops: Operations = {
    ...base,
    invoke: (name, input, signal) => {
      const k = base.upsertOwners.get(name);
      if (k) {
        writtenKinds.push(k);
        timeline.push(`write:${k}`);
        if (k === "kind.a") releaseOwner();
      }
      return base.invoke(name, input, signal);
    },
  };
  const svc = createFillService({
    ops,
    producers: [ownerProd, multiProd],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/repo/a", connectionId: "conn-1" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(rep.status, "completed");
  assert.equal(multiRunCalls, 1, "multi producer should extract once and cache for DAG nodes");
  assert.ok(
    timeline.indexOf("write:kind.a") < timeline.indexOf("owner:end"),
    "independent kind.a must write before owner completes",
  );
  assert.ok(
    timeline.indexOf("owner:end") < timeline.indexOf("write:kind.b"),
    "dependent kind.b must wait until owner completes",
  );
  const byKind = new Map((rep.nodes ?? []).map((n) => [n.kind, n]));
  assert.equal(byKind.get("kind.a")?.unit, "conn-1");
  assert.equal(byKind.get("kind.a")?.counters.created, 1);
  assert.equal(byKind.get("kind.b")?.counters.created, 1);
  assert.equal(byKind.get("kind.owner")?.counters.created, 1);
});

void test("Missing mandatory owner producer skips dependent child instead of running it", async () => {
  let childRan = false;
  const child: FillProducer = {
    id: "child",
    name: "Child",
    coverage: "full",
    produces: ["kind.child"],
    run: () => {
      childRan = true;
      return Promise.resolve({ producerId: "child", commitSha: "sha1", intents: [] });
    },
  };
  const svc = createFillService({
    ops: mockOps({
      "kind.owner": {},
      "kind.child": {
        keyEdge: { relationType: "owned-by", target: "kind.owner", optional: false },
        dag: { root: false, dependencies: [{ targets: ["kind.owner"], requiredForFillOnly: false }] },
      },
    }),
    producers: [child],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const plan = svc.plan(undefined, "ws1", ["kind.child"], { "kind.child": "kind.owner" });
  const childNode = plan.nodes.find((n) => n.kind === "kind.child");
  const ownerNode = plan.nodes.find((n) => n.kind === "kind.owner");
  assert.equal(ownerNode?.status, "skipped");
  assert.equal(ownerNode?.skipReason, "unsupported");
  assert.ok(childNode?.dependsOn.includes(ownerNode!.id));
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      kinds: ["kind.child"],
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.ok(rep.diagnostics?.some((d) => d.code === "missing_parent" && d.kind === "kind.child"));
  assert.equal(childRan, false);
  const finalChild = rep.nodes?.find((n) => n.kind === "kind.child");
  assert.equal(finalChild?.status, "skipped");
  assert.equal(finalChild?.skipReason, "dependency_unavailable");
});

void test("Concurrent AI nodes reserve disjoint token budgets before opening AI calls", async () => {
  const openedBudgets: (number | undefined)[] = [];
  let releaseBoth!: () => void;
  let entered = 0;
  const barrier = new Promise<void>((resolve) => {
    releaseBoth = resolve;
  });
  const mkAiProd = (id: string, kind: string): FillProducer => ({
    id,
    name: id,
    coverage: "full",
    produces: [kind],
    capabilities: ["ai"],
    requiresAi: true,
    run: (_input, ctx) =>
      ctx.runAgentSession!(() =>
        Promise.resolve({
          task: { instructions: "test", initialMessage: "hi" },
          handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
          finish: () => ({ producerId: id, commitSha: "sha1", intents: [] }),
        }),
      ),
  });
  const ai: Ai = {
    open: (req) => {
      openedBudgets.push(req.budget?.maxTokens);
      entered += 1;
      if (entered === 2) releaseBoth();
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: async () => {
          await barrier;
          return {
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: Math.min(200, req.budget?.maxTokens ?? 0) },
          };
        },
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const ops = mockOps({ "kind.a": {}, "kind.b": {} });
  const rp = {
    runId: "run-budget",
    workspaceId: "ws1",
    principalId: "u1",
    automationId: "auto1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    allowedOperations: ops.list(),
    writeOperations: ["kind.a.upsert", "kind.b.upsert"],
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [mkAiProd("ai-a", "kind.a"), mkAiProd("ai-b", "kind.b")],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.runWithPrincipal(
    {
      source: { kind: "directory", path: "/tmp" },
      budget: { maxTokens: 1000 },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
    rp,
    ops.invoke,
  );
  assert.equal(rep.status, "completed");
  assert.deepEqual(openedBudgets, [500, 500]);
  assert.ok(openedBudgets.reduce<number>((sum, v) => sum + (v ?? 0), 0) <= 1000);
});

void test("Schema loading is scoped to requested kinds and required owners", async () => {
  const schemaCalls: string[] = [];
  const base = mockOps({
    "kind.a": {},
    "kind.b": {},
    "kind.c": {},
    "kind.d": {},
    "kind.e": {},
  });
  const ops: Operations = {
    ...base,
    invoke: (name, input, signal) => {
      if (base.schemaReplies.has(name)) schemaCalls.push(name);
      return base.invoke(name, input, signal);
    },
  };
  const prodA: FillProducer = {
    id: "prod-a",
    name: "A",
    coverage: "full",
    produces: ["kind.a"],
    run: () => Promise.resolve({ producerId: "prod-a", commitSha: "sha1", intents: [] }),
  };
  const svc = createFillService({
    ops,
    producers: [prodA],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      kinds: ["kind.a"],
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(rep.status, "completed");
  assert.deepEqual(schemaCalls, ["kind.a.schema"]);
});

void test("Progress journal persistence failure is not silently swallowed", async () => {
  const prod: FillProducer = {
    id: "p1",
    name: "P1",
    coverage: "full",
    produces: ["kind.a"],
    run: () => Promise.resolve({ producerId: "p1", commitSha: "sha1", intents: [] }),
  };
  const svc = createFillService({
    ops: mockOps({ "kind.a": {} }),
    producers: [prod],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
    onProgress: () => Promise.reject(new Error("journal write failed")),
  });
  await assert.rejects(
    () =>
      svc.run(
        {
          source: { kind: "directory", path: "/tmp" },
          scope: { graphId: "ws1", subject: "u1", revision: "1" },
        },
        new AbortController().signal,
      ),
    /journal write failed/,
  );
});

void test("persistedProgress stages automation.run.progress only when row is inserted", async () => {
  const staged: Pick<PlatformEvent, "topic" | "version" | "payload">[] = [];
  let rowCount = 1;
  const mockStorage: Storage = {
    migrate: () => Promise.reject(new Error("Unexpected migration")),
    outbox: {
      initialize: () => Promise.reject(new Error("Unexpected outbox initialization")),
      stage: () => Promise.reject(new Error("Unexpected outbox stage")),
      relay: () => Promise.reject(new Error("Unexpected outbox relay")),
      execute: () => Promise.reject(new Error("Unexpected outbox query")),
    },
    async transaction(_signal, work) {
      const tx = { query: () => Promise.resolve({ rows: rowCount > 0 ? [{ sequence: 3 }] : [] }) };
      return { outcome: "committed", value: await work(tx, Symbol("tx")) };
    },
  };
  const mockEvents: PlatformEvents = {
    emit: () => Promise.reject(new Error("Expected staged event")),
    subscribe: () => {
      throw new Error("Unexpected subscription");
    },
    listEvents: () => [],
    stage: (_handle, ev) => {
      assert.ok(ev.version !== undefined);
      staged.push({ topic: ev.topic, version: ev.version, payload: ev.payload });
      return Promise.resolve();
    },
  };
  const append = persistedProgress(mockStorage, mockEvents);
  const progress = { sequence: 3, at: "2026-12-25T00:00:00.000Z", kind: "progress" as const, value: {} };
  assert.equal(await append(new AbortController().signal, "SQL", "ws1", "run-1", progress), true);
  assert.deepEqual(staged, [
    { topic: "automation.run.progress", version: "1.0.0", payload: { runId: "run-1", sequence: 3 } },
  ]);
  rowCount = 0;
  assert.equal(await append(new AbortController().signal, "SQL", "ws1", "run-1", progress), false);
  assert.equal(staged.length, 1);
});

void test("AI-first rejects mixed plan when rt.ai exists but isAvailable returns false", async () => {
  let ranDet = false;
  const det: FillProducer = {
    id: "det",
    name: "Det",
    coverage: "full",
    produces: ["kind.a"],
    run: () => {
      ranDet = true;
      return Promise.resolve({ producerId: "det", commitSha: "sha1", intents: [] });
    },
  };
  const aiProd: FillProducer = {
    id: "ai-p",
    name: "AI",
    coverage: "full",
    produces: ["kind.b"],
    requiresAi: true,
    capabilities: ["ai"],
    run: () => {
      throw new Error("should not be called");
    },
  };
  const svc = createFillService({
    ops: mockOps({ "kind.a": {}, "kind.b": {} }),
    producers: [det, aiProd],
    ai: {
      isAvailable: () => Promise.resolve(false),
      open: () => {
        throw new Error("should not open session");
      },
    },
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  await assert.rejects(
    () =>
      svc.run(
        {
          source: { kind: "directory", path: "/tmp" },
          scope: { graphId: "ws1", subject: "u1", revision: "1" },
        },
        new AbortController().signal,
      ),
    /AI is not configured in madarch.*ai-p:kind\.b/,
  );
  assert.equal(ranDet, false);
  const preview = await svc.planAsync(undefined, "ws1", undefined, { kind: "directory", path: "/tmp" });
  assert.ok(preview.blockedByAi);
});

void test("Single producer covering two kinds extracts once and writes cross-kind relation once after both endpoints", async () => {
  let runCalls = 0;
  const writes: string[] = [];
  const base = mockOps({
    "kind.a": { relations: { out: ["rel.ab"] } },
    "kind.b": { relations: { in: ["rel.ab"] } },
  });
  const ops: Operations = {
    ...base,
    list: () => [...base.list(), kindA.link.name],
    describe: (name: string) =>
      name === kindA.link.name
        ? { name, owner: "kind.a", description: name, permission: "graph.write", entityKind: "kind.a" }
        : base.describe(name),
    invoke: (name, input, signal) => {
      if (base.upsertOwners.has(name) || name === kindA.link.name) writes.push(name);
      if (name === kindA.link.name)
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "edge-1" }, unchanged: false } });
      return base.invoke(name, input, signal);
    },
  };
  const ev = {
    source: "repo",
    path: "a.ts",
    lineStart: 1,
    lineEnd: 2,
    commitSha: "sha1",
    digest: "d1",
    verifiedAt: "2026-12-25T00:00:00.000Z",
  };
  const prod: FillProducer = {
    id: "combo",
    name: "Combo",
    coverage: "full",
    produces: ["kind.a", "kind.b"],
    run: () => {
      runCalls += 1;
      return Promise.resolve({
        producerId: "combo",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-a",
            entityKind: "kind.a",
            fields: { name: "A" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "entity",
            ref: "ref-b",
            entityKind: "kind.b",
            fields: { name: "B" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "relation",
            relationType: "rel.ab",
            fromRef: "ref-a",
            fromKind: "kind.a",
            toRef: "ref-b",
            toKind: "kind.b",
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const svc = createFillService({
    ops,
    producers: [prod],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(runCalls, 1);
  assert.equal(rep.status, "completed");
  assert.deepEqual(writes, ["kind.a.upsert", "kind.b.upsert", "kind.a.relation.link"]);
});

void test("Sequential AI nodes receive full remaining budget and distinct sessionId", async () => {
  const parentSnapshots: FillAgentSessionInput["committedParents"][] = [];
  const opened: Array<{ runId: string; sessionId?: string; maxTokens?: number }> = [];
  const mkAiProd = (id: string, kind: string): FillProducer => ({
    id,
    name: id,
    coverage: "full",
    produces: [kind],
    requiresAi: true,
    capabilities: ["ai"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(({ committedParents }) => {
        parentSnapshots.push(committedParents);
        return Promise.resolve({
          task: { instructions: "do", initialMessage: "go" },
          handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
          finish: () => ({
            producerId: id,
            commitSha: "sha1",
            intents:
              kind === "kind.owner"
                ? [
                    {
                      intent: "entity",
                      entityKind: kind,
                      ref: "root",
                      fields: {},
                      evidence: ev,
                      validFrom: ev.verifiedAt,
                    },
                  ]
                : [],
          }),
        });
      }),
  });
  let idx = 0;
  const spends = [700, 200];
  const svc = createFillService({
    ops: mockOps({
      "kind.owner": {},
      "kind.child": {
        keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false },
        dag: { root: false, dependencies: [{ targets: ["kind.owner"], requiredForFillOnly: false }] },
      },
    }),
    producers: [mkAiProd("ai-owner", "kind.owner"), mkAiProd("ai-child", "kind.child")],
    ai: {
      isAvailable: () => Promise.resolve(true),
      open: (inp) => {
        opened.push({
          runId: inp.runId,
          ...(inp.sessionId ? { sessionId: inp.sessionId } : {}),
          ...(inp.budget?.maxTokens !== undefined ? { maxTokens: inp.budget.maxTokens } : {}),
        });
        const spent = spends[idx++] ?? 0;
        return Promise.resolve({
          runId: inp.runId,
          signal: new AbortController().signal,
          run: () =>
            Promise.resolve({
              runId: inp.runId,
              outcome: "completed" as const,
              usage: { status: "complete" as const, totalTokens: spent },
              finalSequence: 1,
            }),
          cancel: () => Promise.resolve(),
          close: () => Promise.resolve(),
        });
      },
    },
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rp = {
    runId: "run-seq",
    workspaceId: "ws1",
    automationId: "auto-1",
    principalId: "u1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    allowedOperations: [],
    writeOperations: [],
  };
  const ops = mockOps({
    "kind.owner": {},
    "kind.child": {
      keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false },
      dag: { root: false, dependencies: [{ targets: ["kind.owner"], requiredForFillOnly: false }] },
    },
  });
  const rep = await svc.runWithPrincipal(
    {
      source: { kind: "directory", path: "/tmp" },
      budget: { maxTokens: 1000 },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
    rp,
    ops.invoke,
  );
  assert.equal(rep.status, "completed");
  assert.equal(opened.length, 2);
  assert.deepEqual(parentSnapshots, [undefined, [{ kind: "kind.owner", ref: "root", id: "id-1" }]]);
  assert.deepEqual(
    opened.map((o) => o.maxTokens),
    [1000, 300],
  );
  assert.equal(opened[0]!.runId, "run-seq");
  assert.equal(opened[1]!.runId, "run-seq");
  assert.notEqual(opened[0]!.sessionId, opened[1]!.sessionId);
});

void test("Mismatched explicit producer is skipped instead of executing as wildcard", () => {
  const aiB: FillProducer = {
    id: "ai-b",
    name: "AI B",
    coverage: "full",
    produces: ["kind.b"],
    requiresAi: true,
    capabilities: ["ai"],
    run: () => {
      throw new Error("should not run");
    },
  };
  const plan = buildDagPlan([aiB], new Set(["kind.a", "kind.b"]), {
    producerIds: ["ai-b"],
    kinds: ["kind.a"],
    aiAvailable: false,
  });
  assert.equal(plan.blockedByAi, undefined);
  const mismatch = plan.nodes.find((n) => n.pluginId === "ai-b");
  assert.equal(mismatch?.status, "skipped");
  assert.equal(mismatch?.skipReason, "coverage_mismatch");
  assert.ok(plan.diagnostics.some((d) => d.code === "unsupported_kind" && d.producerIds?.includes("ai-b")));
});

void test("Run with only unsupported kind returns partial status and retry enabled", async () => {
  const svc = createFillService({
    ops: mockOps({ "kind.a": {} }),
    producers: [],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      kinds: ["kind.missing"],
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(rep.status, "partial");
  assert.equal(rep.actions?.retry, true);
  assert.equal(rep.nodes?.[0]?.status, "skipped");
});

void test("Cross-kind relation is written before dependent node C runs and reads graph", async () => {
  const base = mockOps({
    "kind.a": { relations: { out: ["rel.ab"] } },
    "kind.b": { relations: { in: ["rel.ab"] } },
    "kind.c": {},
  });
  const events: string[] = [];
  let relationPresentWhenCRan = false;
  let relationWritten = false;
  const ops: Operations = {
    list: () => [...base.list(), kindA.link.name],
    describe: (name) =>
      name === kindA.link.name
        ? { name, owner: "kind.a", description: name, permission: "graph.write", entityKind: "kind.a" }
        : base.describe(name),
    invoke: (name, input, signal) => {
      if (name === kindA.upsert.name) {
        events.push("write:kind.a");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-a" }, unchanged: false } });
      }
      if (name === kindB.upsert.name) {
        events.push("write:kind.b");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-b" }, unchanged: false } });
      }
      if (name === kindA.link.name) {
        relationWritten = true;
        events.push("write:rel.ab");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "edge-ab" }, unchanged: false } });
      }
      if (name === kindC.upsert.name) {
        events.push("write:kind.c");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-c" }, unchanged: false } });
      }
      return base.invoke(name, input, signal);
    },
  };
  const ev = {
    source: "repo",
    path: "a.ts",
    lineStart: 1,
    lineEnd: 2,
    commitSha: "sha1",
    digest: "d1",
    verifiedAt: "2026-12-25T00:00:00.000Z",
  };
  const prodAB: FillProducer = {
    id: "combo-ab",
    name: "Combo AB",
    coverage: "full",
    produces: ["kind.a", "kind.b"],
    run: () =>
      Promise.resolve({
        producerId: "combo-ab",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-a",
            entityKind: "kind.a",
            fields: { name: "A" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "entity",
            ref: "ref-b",
            entityKind: "kind.b",
            fields: { name: "B" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "relation",
            relationType: "rel.ab",
            fromRef: "ref-a",
            fromKind: "kind.a",
            toRef: "ref-b",
            toKind: "kind.b",
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      }),
  };
  const prodC: FillProducer = {
    id: "prod-c",
    name: "Producer C",
    coverage: "full",
    produces: ["kind.c"],
    reads: ["kind.a", "kind.b"],
    run: () => {
      relationPresentWhenCRan = relationWritten;
      events.push("run:prod-c");
      return Promise.resolve({
        producerId: "prod-c",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-c",
            entityKind: "kind.c",
            fields: { name: "C" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const svc = createFillService({
    ops,
    producers: [prodAB, prodC],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(
    rep.status,
    "completed",
    JSON.stringify({ status: rep.status, problems: rep.problems, nodes: rep.nodes, events }),
  );
  assert.equal(relationPresentWhenCRan, true);
  assert.ok(events.indexOf("write:rel.ab") < events.indexOf("run:prod-c"));
});

void test("Cross-kind relation A->B becoming ready during X->Y flush still precedes dependent C", async () => {
  const events: string[] = [];
  let relAbWritten = false;
  let relAbPresentWhenCRan = false;

  let markRelXyEntered!: () => void;
  const relXyEntered = new Promise<void>((r) => {
    markRelXyEntered = r;
  });
  let releaseRelXy!: () => void;
  const relXyGate = new Promise<void>((r) => {
    releaseRelXy = r;
  });
  const base = mockOps({
    "kind.a": { relations: { out: ["rel.ab"] } },
    "kind.b": { relations: { in: ["rel.ab"] } },
    "kind.c": {},
    "kind.x": { relations: { out: ["rel.xy"] } },
    "kind.y": { relations: { in: ["rel.xy"] } },
  });
  const ops: Operations = {
    list: () => [...base.list(), kindA.link.name, kindX.link.name],
    describe: (name) =>
      name === kindA.link.name
        ? { name, owner: "kind.a", description: name, permission: "graph.write", entityKind: "kind.a" }
        : name === kindX.link.name
          ? { name, owner: "kind.x", description: name, permission: "graph.write", entityKind: "kind.x" }
          : base.describe(name),
    invoke: async (name, input, signal) => {
      if (name === kindA.upsert.name) {
        events.push("write:kind.a");
        return { outcome: "committed", value: { entity: { id: "id-a" }, unchanged: false } };
      }
      if (name === kindB.upsert.name) {
        events.push("write:kind.b");
        return { outcome: "committed", value: { entity: { id: "id-b" }, unchanged: false } };
      }
      if (name === kindX.upsert.name) {
        events.push("write:kind.x");
        return { outcome: "committed", value: { entity: { id: "id-x" }, unchanged: false } };
      }
      if (name === kindY.upsert.name) {
        events.push("write:kind.y");
        return { outcome: "committed", value: { entity: { id: "id-y" }, unchanged: false } };
      }
      if (name === kindX.link.name) {
        events.push("write:rel.xy:start");
        markRelXyEntered();
        await bNodeDone;
        events.push("write:rel.xy:b-done-while-flushing");
        await relXyGate;
        events.push("write:rel.xy:end");
        return { outcome: "committed", value: { entity: { id: "edge-xy" }, unchanged: false } };
      }
      if (name === kindA.link.name) {
        relAbWritten = true;
        events.push("write:rel.ab");
        return { outcome: "committed", value: { entity: { id: "edge-ab" }, unchanged: false } };
      }
      if (name === kindC.upsert.name) {
        events.push("write:kind.c");
        return { outcome: "committed", value: { entity: { id: "id-c" }, unchanged: false } };
      }
      return base.invoke(name, input, signal);
    },
  };
  const ev = {
    source: "repo",
    path: "a.ts",
    lineStart: 1,
    lineEnd: 2,
    commitSha: "sha1",
    digest: "d1",
    verifiedAt: "2026-12-25T00:00:00.000Z",
  };
  const prodAB: FillProducer = {
    id: "combo-ab",
    name: "Combo AB",
    coverage: "full",
    produces: ["kind.a", "kind.b"],
    run: () =>
      Promise.resolve({
        producerId: "combo-ab",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-a",
            entityKind: "kind.a",
            fields: { name: "A" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "entity",
            ref: "ref-b",
            entityKind: "kind.b",
            fields: { name: "B" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "relation",
            relationType: "rel.ab",
            fromRef: "ref-a",
            fromKind: "kind.a",
            toRef: "ref-b",
            toKind: "kind.b",
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      }),
  };
  const prodXY: FillProducer = {
    id: "combo-xy",
    name: "Combo XY",
    coverage: "full",
    produces: ["kind.x", "kind.y"],
    run: () =>
      Promise.resolve({
        producerId: "combo-xy",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-x",
            entityKind: "kind.x",
            fields: { name: "X" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "entity",
            ref: "ref-y",
            entityKind: "kind.y",
            fields: { name: "Y" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "relation",
            relationType: "rel.xy",
            fromRef: "ref-x",
            fromKind: "kind.x",
            toRef: "ref-y",
            toKind: "kind.y",
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      }),
  };
  const prodC: FillProducer = {
    id: "prod-c",
    name: "Producer C",
    coverage: "full",
    produces: ["kind.c"],
    reads: ["kind.a", "kind.b"],
    run: () => {
      relAbPresentWhenCRan = relAbWritten;
      events.push("run:prod-c");
      return Promise.resolve({
        producerId: "prod-c",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-c",
            entityKind: "kind.c",
            fields: { name: "C" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  let bDone!: () => void;
  const bNodeDone = new Promise<void>((r) => {
    bDone = r;
  });
  const svc = createFillService({
    ops,
    producers: [prodAB, prodXY, prodC],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
    onProgress: (_runId, event) => {
      if (event.type === "node.updated" && event.node.kind === "kind.b" && event.node.status === "done") {
        bDone();
      }
      return Promise.resolve();
    },
  });
  const runPromise = svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  // Wait until rel.xy is actively flushing AND B has transitioned to done during that flush.
  await relXyEntered;
  await bNodeDone;
  releaseRelXy();
  const rep = await runPromise;
  assert.equal(
    rep.status,
    "completed",
    JSON.stringify({ status: rep.status, problems: rep.problems, nodes: rep.nodes, events }),
  );
  assert.equal(relAbPresentWhenCRan, true, JSON.stringify({ events }));
  assert.ok(events.indexOf("write:rel.ab") < events.indexOf("run:prod-c"), JSON.stringify({ events }));
});

void test("Failed required cross-relation A->B skips dependent C while independent D completes", async () => {
  const events: string[] = [];
  let cRan = false;
  let dRan = false;
  const base = mockOps({
    "kind.a": { relations: { out: ["rel.ab"] } },
    "kind.b": { relations: { in: ["rel.ab"] } },
    "kind.c": {},
    "kind.d": {},
  });
  const ops: Operations = {
    list: () => [...base.list(), kindA.link.name],
    describe: (name) =>
      name === kindA.link.name
        ? { name, owner: "kind.a", description: name, permission: "graph.write", entityKind: "kind.a" }
        : base.describe(name),
    invoke: (name, input, signal) => {
      if (name === kindA.upsert.name) {
        events.push("write:kind.a");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-a" }, unchanged: false } });
      }
      if (name === kindB.upsert.name) {
        events.push("write:kind.b");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-b" }, unchanged: false } });
      }
      if (name === kindA.link.name) {
        events.push("write:rel.ab:fail");
        return Promise.reject(new Error("rel.ab write failed"));
      }
      if (name === kindD.upsert.name) {
        events.push("write:kind.d");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-d" }, unchanged: false } });
      }
      return base.invoke(name, input, signal);
    },
  };
  const ev = {
    source: "repo",
    path: "a.ts",
    lineStart: 1,
    lineEnd: 2,
    commitSha: "sha1",
    digest: "d1",
    verifiedAt: "2026-12-25T00:00:00.000Z",
  };
  const prodAB: FillProducer = {
    id: "combo-ab",
    name: "Combo AB",
    coverage: "full",
    produces: ["kind.a", "kind.b"],
    run: () =>
      Promise.resolve({
        producerId: "combo-ab",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-a",
            entityKind: "kind.a",
            fields: { name: "A" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "entity",
            ref: "ref-b",
            entityKind: "kind.b",
            fields: { name: "B" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "relation",
            relationType: "rel.ab",
            fromRef: "ref-a",
            fromKind: "kind.a",
            toRef: "ref-b",
            toKind: "kind.b",
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      }),
  };
  const prodC: FillProducer = {
    id: "prod-c",
    name: "Producer C",
    coverage: "full",
    produces: ["kind.c"],
    reads: ["kind.a", "kind.b"],
    run: () => {
      cRan = true;
      events.push("run:prod-c");
      return Promise.resolve({
        producerId: "prod-c",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-c",
            entityKind: "kind.c",
            fields: { name: "C" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const prodD: FillProducer = {
    id: "prod-d",
    name: "Producer D",
    coverage: "full",
    produces: ["kind.d"],
    run: () => {
      dRan = true;
      events.push("run:prod-d");
      return Promise.resolve({
        producerId: "prod-d",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-d",
            entityKind: "kind.d",
            fields: { name: "D" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const svc = createFillService({
    ops,
    producers: [prodAB, prodC, prodD],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(cRan, false, JSON.stringify({ events, nodes: rep.nodes }));
  assert.equal(dRan, true, JSON.stringify({ events, nodes: rep.nodes }));
  assert.equal(rep.status, "partial", JSON.stringify({ status: rep.status, problems: rep.problems, nodes: rep.nodes }));
  const nodeC = rep.nodes?.find((n) => n.kind === "kind.c");
  const nodeD = rep.nodes?.find((n) => n.kind === "kind.d");
  assert.equal(nodeC?.status, "skipped");
  assert.equal(nodeC?.skipReason, "dependency_unavailable");
  assert.equal(nodeD?.status, "done");
});

void test("Cross-kind relation index scales by kind pair with many pending relations and unfinished parents", async () => {
  const events: string[] = [];
  let releaseB!: () => void;
  const bGate = new Promise<void>((r) => {
    releaseB = r;
  });
  let relAbWrites = 0;
  const base = mockOps({
    "kind.a": { relations: { out: ["rel.ab"] } },
    "kind.b": { relations: { in: ["rel.ab"] } },
    "kind.c": {},
    "kind.d": {},
  });
  const ops: Operations = {
    list: () => [...base.list(), kindA.link.name],
    describe: (name) =>
      name === kindA.link.name
        ? { name, owner: "kind.a", description: name, permission: "graph.write", entityKind: "kind.a" }
        : base.describe(name),
    invoke: (name, input, signal) => {
      if (name === kindA.upsert.name) {
        events.push("write:kind.a");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-a" }, unchanged: false } });
      }
      if (name === kindB.upsert.name) {
        return bGate.then(() => {
          events.push("write:kind.b");
          return { outcome: "committed", value: { entity: { id: "id-b" }, unchanged: false } };
        });
      }
      if (name === kindA.link.name) {
        relAbWrites++;
        if (relAbWrites === 1) events.push("write:rel.ab");
        return Promise.resolve({ outcome: "committed", value: { unchanged: false } });
      }
      if (name === kindC.upsert.name) {
        events.push("write:kind.c");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-c" }, unchanged: false } });
      }
      if (name === kindD.upsert.name) {
        events.push("write:kind.d");
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-d" }, unchanged: false } });
      }
      return base.invoke(name, input, signal);
    },
  };
  const ev = {
    source: "repo",
    path: "a.ts",
    lineStart: 1,
    lineEnd: 2,
    commitSha: "sha1",
    digest: "d1",
    verifiedAt: "2026-12-25T00:00:00.000Z",
  };
  const manyRelations = Array.from({ length: 2000 }, (_, i) => ({
    intent: "relation" as const,
    relationType: "rel.ab",
    fromRef: "ref-a",
    fromKind: "kind.a",
    toRef: `ref-b-${String(i)}`,
    toKind: "kind.b",
    evidence: ev,
    validFrom: ev.verifiedAt,
  }));
  const prodAB: FillProducer = {
    id: "combo-ab-many",
    name: "Combo AB Many",
    coverage: "full",
    produces: ["kind.a", "kind.b"],
    run: () =>
      Promise.resolve({
        producerId: "combo-ab-many",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-a",
            entityKind: "kind.a",
            fields: { name: "A" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          ...Array.from({ length: 2000 }, (_, i) => ({
            intent: "entity" as const,
            ref: `ref-b-${String(i)}`,
            entityKind: "kind.b",
            fields: { name: `B${String(i)}` },
            evidence: ev,
            validFrom: ev.verifiedAt,
          })),
          ...manyRelations,
        ],
      }),
  };
  const prodC: FillProducer = {
    id: "prod-c-many",
    name: "Producer C Many",
    coverage: "full",
    produces: ["kind.c"],
    reads: ["kind.a", "kind.b"],
    run: () => {
      events.push("run:prod-c");
      return Promise.resolve({
        producerId: "prod-c-many",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-c",
            entityKind: "kind.c",
            fields: { name: "C" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const prodD: FillProducer = {
    id: "prod-d-many",
    name: "Producer D Many",
    coverage: "full",
    produces: ["kind.d"],
    run: () => {
      events.push("run:prod-d");
      releaseB();
      return Promise.resolve({
        producerId: "prod-d-many",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-d",
            entityKind: "kind.d",
            fields: { name: "D" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const svc = createFillService({
    ops,
    producers: [prodAB, prodC, prodD],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(
    rep.status,
    "completed",
    JSON.stringify({ status: rep.status, problems: rep.problems, nodes: rep.nodes }),
  );
  assert.equal(relAbWrites, 2000);
  assert.ok(events.indexOf("run:prod-d") < events.indexOf("write:rel.ab"), JSON.stringify(events));
  assert.ok(events.indexOf("write:rel.ab") < events.indexOf("run:prod-c"), JSON.stringify(events));
});

void test("Structural gate: cross-kind relation checks are indexed by kind pair", () => {
  const orchSrc = fs.readFileSync(path.resolve("plugins/platform/fill/src/orchestrator.ts"), "utf8");
  assert.equal(orchSrc.includes("pendingByPair"), true);
  assert.equal(orchSrc.includes("failedByPair"), true);
  assert.equal(orchSrc.includes("pendingCrossRelations"), false);
  assert.equal(orchSrc.includes("failedCrossRelations"), false);
});

void test("Structural gate: single unified FillProducer contract without FillAgentProducer", () => {
  const contractSrc = fs.readFileSync(path.resolve("packages/contracts/fill/src/index.ts"), "utf8");
  const orchSrc = fs.readFileSync(path.resolve("plugins/platform/fill/src/orchestrator.ts"), "utf8");
  assert.equal(contractSrc.includes("FillAgentProducer"), false);
  assert.equal(contractSrc.includes("createSession"), false);
  assert.equal(orchSrc.includes("createSession"), false);
  assert.equal(orchSrc.includes("runAgentFill"), false);
});

void test("Scheduler flushes ready cross-kind relations for unblocked dependent while alternative branch X is still running", async () => {
  const events: string[] = [];
  let releaseX!: () => void;
  const xGate = new Promise<void>((resolve) => {
    releaseX = resolve;
  });
  let releaseB!: () => void;
  const bGate = new Promise<void>((resolve) => {
    releaseB = resolve;
  });
  const base = mockOps({
    "kind.a": { relations: { out: ["rel.ab"] } },
    "kind.b": { relations: { in: ["rel.ab"] } },
    "kind.c": { dag: { dependencies: [{ targets: ["kind.a", "kind.x"] }] } },
    "kind.x": {},
  });
  const ops: Operations = {
    list: () => [...base.list(), kindA.link.name],
    describe: (name) =>
      name === kindA.link.name
        ? { name, owner: "kind.a", description: name, permission: "graph.write", entityKind: "kind.a" }
        : base.describe(name),
    invoke: (name, input, ctx) => {
      if (name === kindA.link.name) {
        events.push("write:rel.ab");
        return Promise.resolve({ outcome: "committed", value: { unchanged: false } });
      }
      if (name === kindA.upsert.name) {
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-a" }, unchanged: false } });
      }
      if (name === kindB.upsert.name) {
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-b" }, unchanged: false } });
      }
      return base.invoke(name, input, ctx);
    },
  };
  const prodA: FillProducer = {
    id: "prod-a",
    name: "Producer A",
    coverage: "full",
    produces: ["kind.a"],
    run: () => {
      events.push("run:prod-a");
      return Promise.resolve({
        producerId: "prod-a",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-a",
            entityKind: "kind.a",
            fields: { name: "A" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
          {
            intent: "relation",
            relationType: "rel.ab",
            fromKind: "kind.a",
            fromRef: "ref-a",
            toKind: "kind.b",
            toRef: "ref-b",
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const prodB: FillProducer = {
    id: "prod-b",
    name: "Producer B",
    coverage: "full",
    produces: ["kind.b"],
    run: async () => {
      events.push("run:prod-b");
      await bGate;
      events.push("done:prod-b");
      return {
        producerId: "prod-b",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-b",
            entityKind: "kind.b",
            fields: { name: "B" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      };
    },
  };
  const prodC: FillProducer = {
    id: "prod-c",
    name: "Producer C",
    coverage: "full",
    produces: ["kind.c"],
    reads: ["kind.b"],
    run: () => {
      events.push("run:prod-c");
      releaseX();
      return Promise.resolve({
        producerId: "prod-c",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-c",
            entityKind: "kind.c",
            fields: { name: "C" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      });
    },
  };
  const prodX: FillProducer = {
    id: "prod-x",
    name: "Producer X",
    coverage: "full",
    produces: ["kind.x"],
    run: async () => {
      events.push("run:prod-x");
      releaseB();
      const timedOut = await Promise.race([
        xGate.then(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 2000)),
      ]);
      events.push(timedOut ? "timeout:prod-x" : "done:prod-x");
      assert.equal(timedOut, false, "Dependent node C must start while unrelated node X is still running");
      return {
        producerId: "prod-x",
        commitSha: "sha1",
        intents: [
          {
            intent: "entity",
            ref: "ref-x",
            entityKind: "kind.x",
            fields: { name: "X" },
            evidence: ev,
            validFrom: ev.verifiedAt,
          },
        ],
      };
    },
  };
  const svc = createFillService({
    ops,
    producers: [prodA, prodB, prodC, prodX],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const rep = await svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
    },
    new AbortController().signal,
  );
  assert.equal(rep.status, "completed", JSON.stringify({ status: rep.status, problems: rep.problems }));
  const relWriteIdx = events.indexOf("write:rel.ab");
  const runCIdx = events.indexOf("run:prod-c");
  const doneXIdx = events.indexOf("done:prod-x");
  assert.ok(relWriteIdx >= 0, `Expected write:rel.ab in ${JSON.stringify(events)}`);
  assert.ok(runCIdx >= 0, `Expected run:prod-c in ${JSON.stringify(events)}`);
  assert.ok(doneXIdx >= 0, `Expected done:prod-x in ${JSON.stringify(events)}`);
  assert.ok(relWriteIdx < runCIdx, JSON.stringify(events));
  assert.ok(runCIdx < doneXIdx, JSON.stringify(events));
});

const runParentScenario = (svc: ReturnType<typeof createFillService>, kinds?: readonly string[]) =>
  svc.run(
    {
      source: { kind: "directory", path: "/tmp" },
      scope: { graphId: "ws1", subject: "u1", revision: "1" },
      ...(kinds ? { kinds } : {}),
    },
    new AbortController().signal,
  );
const sameBatchParentProducer: FillProducer = {
  id: "items",
  name: "Items",
  coverage: "full",
  produces: ["item"],
  run: () =>
    Promise.resolve({
      producerId: "items",
      commitSha: ev.commitSha,
      intents: [
        ["child", "parent"],
        ["parent", "existing"],
      ].map(([key = "", parent = ""]) => ({
        intent: "entity",
        entityKind: "item",
        ref: key,
        fields: { key },
        evidence: ev,
        validFrom: ev.verifiedAt,
        requiredRelations: { parent: [{ ref: parent, kind: "item", where: { key: parent } }] },
      })),
    }),
};
void test("Alternative parents allow a child to run when another producer fails", async () => {
  const calls: string[] = [];
  const producer = (kind: string, fails = false): FillProducer => ({
    id: kind,
    name: kind,
    coverage: "full",
    produces: [kind],
    run: () => {
      calls.push(kind);
      if (fails) throw new Error("unavailable");
      return Promise.resolve({ producerId: kind, commitSha: "sha1", intents: [] });
    },
  });
  const svc = createFillService({
    ops: mockOps({
      a: {},
      b: {},
      c: {},
      child: {
        dag: {
          dependencies: [
            { relationType: "alternative", targets: ["a", "b"] },
            { relationType: "mandatory", targets: ["c"] },
          ],
        },
      },
    }),
    producers: [producer("a", true), producer("b"), producer("c"), producer("child")],
    lifecycle: new AbortController().signal,
    now: () => ev.verifiedAt,
    readTools: [],
  });
  const report = await runParentScenario(svc, ["child"]);
  assert.equal(report.nodes?.find((n) => n.kind === "child")?.status, "done");
  assert.ok(calls.indexOf("b") < calls.indexOf("child"));
  assert.ok(calls.indexOf("c") < calls.indexOf("child"));
});

void test("Same-kind required relation resolves a parent committed in an earlier wave", async () => {
  const writes: GraphRow["requiredRelations"][] = [];
  const base = mockOps({ item: { dag: { dependencies: [{ relationType: "parent", targets: ["item"] }] } } });
  const svc = createFillService({
    ops: {
      ...base,
      invoke: (op, input, signal) => {
        if (op === itemOps.resolve.name && graphRow.parse(input).key === "existing")
          return Promise.resolve({ entity: { id: "existing-id" } });
        if (op === itemOps.upsert.name) writes.push(graphRow.parse(input).requiredRelations);
        return base.invoke(op, input, signal);
      },
    },
    producers: [sameBatchParentProducer],
    lifecycle: new AbortController().signal,
    now: () => ev.verifiedAt,
    readTools: [],
  });
  const report = await runParentScenario(svc);
  assert.equal(report.status, "completed");
  assert.deepEqual(writes, [{ parent: ["existing-id"] }, { parent: ["id-1"] }]);
});

const recordEntityWrites = (ops: ReturnType<typeof mockOps>, writes: string[]): Operations => ({
  ...ops,
  invoke: (op, input, signal) => {
    if (ops.upsertOwners.has(op)) writes.push(op);
    return ops.invoke(op, input, signal);
  },
});
void test("Same batch keeps parent and child with the same ref in different kinds", async () => {
  const writes: string[] = [];
  const base = mockOps({
    parent: {},
    child: { dag: { dependencies: [{ relationType: "parent", targets: ["parent"] }] } },
  });
  const evidence = { evidence: ev, validFrom: ev.verifiedAt };
  const intents = [
    {
      intent: "entity",
      entityKind: "child",
      ref: "shared",
      fields: {},
      ...evidence,
      requiredRelations: { parent: [{ ref: "shared", kind: "parent", where: {} }] },
    },
    { intent: "entity", entityKind: "parent", ref: "shared", fields: {}, ...evidence },
  ] as const;
  const { entities, relations } = splitIntents(intents);
  const producer = sameBatchParentProducer;
  await executeIntents(
    {
      ops: recordEntityWrites(base, writes),
      catalog: discoverKinds(base),
      schemas: new Map(),
      refToId: new Map(),
      committedByKind: new Map(),
      signal: new AbortController().signal,
    },
    makeTracker(producer, "test", []),
    "run",
    entities,
    relations,
  );
  assert.deepEqual(writes, ["parent.upsert", "child.upsert"]);
});
