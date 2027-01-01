import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ai } from "../packages/contracts/ai/src/index.ts";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { fixtureFillOperations } from "../test-support/fill-test-operations.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { buildDagPlan } from "../packages/fill-plan/src/index.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

function makeOps(writableKinds: readonly string[], owners: Record<string, string> = {}) {
  const written: Array<{ op: string; input: GraphRow }> = [];
  const names = new Map<string, { kind: string; role: "upsert" | "schema" | "resolve" }>();
  for (const kind of writableKinds) {
    const operations = fixtureFillOperations(kind);
    for (const role of ["upsert", "schema", "resolve"] as const) {
      names.set(operations[role].name, { kind, role });
    }
  }
  const ops: Operations = {
    list: () => [...names.keys()],
    describe: (name) => {
      const entry = names.get(name);
      return entry
        ? { name, owner: entry.kind, description: name, permission: "graph.write", entityKind: entry.kind }
        : undefined;
    },
    invoke: (name, input) => {
      const entry = names.get(name);
      if (entry?.role === "schema") {
        const { kind } = entry;
        const owner = owners[kind];
        return Promise.resolve({
          kind,
          prefix: kind,
          ...(owner ? { keyEdge: { type: "belongs_to", target: owner, requiredForFill: true } } : {}),
        });
      }
      if (entry?.role === "upsert") {
        written.push({ op: name, input: graphRow.parse(input) });
        return Promise.resolve({
          outcome: "committed",
          value: { entity: { id: `id-${String(written.length)}` }, unchanged: false },
        });
      }
      return Promise.resolve({});
    },
  };
  return { ops, written };
}

function makeEvidence() {
  return {
    source: "test",
    path: "a.ts",
    lineStart: 1,
    lineEnd: 2,
    commitSha: "abc123",
    digest: "d1",
    verifiedAt: "2026-12-25T00:00:00.000Z",
  };
}

function makeSpecializedProducer(
  id: string,
  produces: readonly string[],
  calls: string[],
  opts: { fail?: boolean } = {},
): FillProducer {
  return {
    id,
    name: `Specialized ${id}`,
    coverage: "full",
    produces,
    run: (input) => {
      calls.push(`${id}:${input.requestId ?? ""}`);
      if (opts.fail) return Promise.reject(new Error(`${id} failed`));
      return Promise.resolve({
        producerId: id,
        commitSha: "abc123",
        intents: produces.map((kind) => ({
          intent: "entity" as const,
          ref: `${id}:${kind}:1`,
          entityKind: kind,
          fields: { title: `${kind} item` },
          evidence: makeEvidence(),
          validFrom: "2026-12-25T00:00:00.000Z",
        })),
      });
    },
  };
}

function makeGapProducer(id: string, calls: string[], opts: { fail?: boolean; delayMs?: number } = {}): FillProducer {
  return {
    id,
    name: `Agent ${id}`,
    coverage: "gaps",
    capabilities: ["ai", "graph.read"],
    requiresAi: true,
    produces: "*",
    run: async (input) => {
      calls.push(`${id}:${(input as { kinds?: readonly string[] }).kinds?.join(",") ?? "*"}`);
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.fail) throw new Error(`${id} failed`);
      const kinds = (input as { kinds?: readonly string[] }).kinds ?? [];
      return {
        producerId: id,
        commitSha: "abc123",
        intents: kinds.map((kind) => ({
          intent: "entity" as const,
          ref: `${id}:${kind}:1`,
          entityKind: kind,
          fields: { title: `${kind} by ${id}` },
          evidence: makeEvidence(),
          validFrom: "2026-12-25T00:00:00.000Z",
        })),
      };
    },
  };
}

void test("Uncovered kind falls back to general agent without explicit producerIds and blocks before any write when AI is unavailable", async () => {
  const calls: string[] = [];
  const { ops, written } = makeOps(["kind.a", "kind.b"]);
  const svc = createFillService({
    ops,
    producers: [makeSpecializedProducer("spec-a", ["kind.a"], calls), makeGapProducer("agent", calls)],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });

  const plan = await svc.planAsync(undefined, "ws-1", ["kind.a", "kind.b"]);
  const gapNode = plan.nodes.find((n) => n.kind === "kind.b");
  assert.ok(gapNode && gapNode.pluginId === "agent" && gapNode.reason === "gap" && gapNode.requiresAi === true);
  assert.ok(plan.blockedByAi, "mixed plan must be blocked when AI is unavailable");
  assert.deepEqual(plan.blockedByAi.nodeIds, [gapNode.id]);
  assert.match(plan.blockedByAi.message, /agent:kind\.b/);
  assert.match(plan.blockedByAi.message, /CLI\/MCP/);
  assert.deepEqual(plan.blockedByAi.actions, ["configure_ai", "external_agent_cli_mcp"]);

  await assert.rejects(
    () =>
      svc.run(
        {
          scope: { graphId: "ws-1", subject: "user-1", revision: "1" },
          source: { kind: "git-repo", path: "/repo" },
          kinds: ["kind.a", "kind.b"],
        },
        new AbortController().signal,
      ),
    (err) => err instanceof Error && /agent:kind\.b/.test(err.message) && /CLI\/MCP/.test(err.message),
  );
  assert.deepEqual(calls, [], "no producer may run when AI is unavailable");
  assert.deepEqual(written, [], "no entity may be written when AI is unavailable");
});

void test("Plan without AI-requiring node runs normally in the same workspace when AI is unavailable", async () => {
  const calls: string[] = [];
  const { ops, written } = makeOps(["kind.a", "kind.b"]);
  const svc = createFillService({
    ops,
    producers: [makeSpecializedProducer("spec-a", ["kind.a"], calls), makeGapProducer("agent", calls)],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });

  const plan = await svc.planAsync(undefined, "ws-1", ["kind.a"]);
  assert.equal(plan.blockedByAi, undefined);
  assert.deepEqual(
    plan.producers.map((p) => p.id),
    ["spec-a"],
    "unused fallback agent must not be pulled into non-AI plan",
  );

  const report = await svc.run(
    {
      scope: { graphId: "ws-1", subject: "user-1", revision: "1" },
      source: { kind: "git-repo", path: "/repo" },
      kinds: ["kind.a"],
    },
    new AbortController().signal,
  );
  assert.equal(report.status, "completed");
  assert.equal(report.nodesWritten, 1);
  assert.equal(calls.length, 1);
  assert.equal(written.length, 1);
});

void test("Mixed plan executes specialized and general agent branches; gap failure does not retry specialized step", async () => {
  const calls: string[] = [];
  const { ops } = makeOps(["kind.a", "kind.b"]);
  const mockAi: Ai = {
    isAvailable: () => Promise.resolve(true),
    open: () => Promise.reject(new Error("should not be called by stub producer")),
  };
  const svc = createFillService({
    ai: mockAi,
    ops,
    producers: [makeSpecializedProducer("spec-a", ["kind.a"], calls), makeGapProducer("agent", calls, { fail: true })],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });

  const report = await svc.run(
    {
      scope: { graphId: "ws-1", subject: "user-1", revision: "1" },
      source: { kind: "git-repo", path: "/repo" },
      kinds: ["kind.a", "kind.b"],
    },
    new AbortController().signal,
  );
  assert.equal(report.status, "partial");
  assert.equal(report.nodesWritten, 1);
  const specNode = report.nodes?.find((n) => n.pluginId === "spec-a");
  const gapNode = report.nodes?.find((n) => n.pluginId === "agent");
  assert.equal(specNode?.status, "done");
  assert.equal(gapNode?.status, "failed");
  assert.equal(calls.filter((c) => c.startsWith("spec-a:")).length, 1, "specialized step must not be retried");
  assert.equal(calls.filter((c) => c.startsWith("agent:")).length, 1);
});

void test("Ambiguous specialized or gap coverage produces coverage_conflict diagnostic unless explicitly assigned", () => {
  const calls: string[] = [];
  const active = new Set(["kind.a", "kind.b"]);
  const full1 = makeSpecializedProducer("spec-1", ["kind.a"], calls);
  const full2 = makeSpecializedProducer("spec-2", ["kind.a"], calls);
  const gap1 = makeGapProducer("agent-1", calls);
  const gap2 = makeGapProducer("agent-2", calls);

  const conflictPlan = buildDagPlan([full1, full2, gap1, gap2], active, {
    kinds: ["kind.a", "kind.b"],
    aiAvailable: true,
  });
  const conflicts = conflictPlan.diagnostics.filter((d) => d.code === "coverage_conflict");
  assert.equal(conflicts.length, 2, "both full and gap ambiguity must produce coverage_conflict");
  assert.deepEqual(conflicts[0]?.producerIds, ["spec-1", "spec-2"]);
  assert.deepEqual(conflicts[1]?.producerIds, ["agent-1", "agent-2"]);

  const resolvedPlan = buildDagPlan([full1, full2, gap1, gap2], active, {
    kinds: ["kind.a", "kind.b"],
    assignments: { "kind.a": "spec-2", "kind.b": "agent-2" },
    aiAvailable: true,
  });
  assert.equal(resolvedPlan.diagnostics.filter((d) => d.code === "coverage_conflict").length, 0);
  assert.equal(resolvedPlan.nodes.find((n) => n.kind === "kind.a")?.pluginId, "spec-2");
  assert.equal(resolvedPlan.nodes.find((n) => n.kind === "kind.b")?.pluginId, "agent-2");

  const badAssignmentPlan = buildDagPlan([full1, full2, gap1, gap2], active, {
    kinds: ["kind.a", "kind.b"],
    assignments: { "kind.a": "missing", "kind.b": "missing-gap" },
    aiAvailable: true,
  });
  assert.equal(badAssignmentPlan.diagnostics.filter((d) => d.code === "coverage_conflict").length, 2);
});

void test("Kinds with explicit specialized producerIds still fall back to general agent and block without AI", async () => {
  const calls: string[] = [];
  const { ops, written } = makeOps(["kind.a", "kind.b"]);
  const svc = createFillService({
    ops,
    producers: [makeSpecializedProducer("spec-a", ["kind.a"], calls), makeGapProducer("agent", calls)],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });

  const plan = await svc.planAsync(["spec-a"], "ws-1", ["kind.a", "kind.b"]);
  assert.equal(
    plan.diagnostics.filter((d) => d.code === "unsupported_kind").length,
    0,
    "uncovered kind must use general agent instead of unsupported_kind when producerIds is passed",
  );
  const gapNode = plan.nodes.find((n) => n.kind === "kind.b");
  assert.ok(gapNode && gapNode.pluginId === "agent" && gapNode.reason === "gap" && gapNode.requiresAi === true);
  assert.ok(plan.blockedByAi, "mixed plan with explicit producerIds must be blocked when AI is unavailable");
  assert.deepEqual(plan.blockedByAi.nodeIds, [gapNode.id]);

  await assert.rejects(
    () =>
      svc.run(
        {
          scope: { graphId: "ws-1", subject: "user-1", revision: "1" },
          source: { kind: "git-repo", path: "/repo" },
          producers: ["spec-a"],
          kinds: ["kind.a", "kind.b"],
        },
        new AbortController().signal,
      ),
    (err) => err instanceof Error && /agent:kind\.b/.test(err.message) && /CLI\/MCP/.test(err.message),
  );
  assert.deepEqual(calls, [], "no producer may run when AI is unavailable");
  assert.deepEqual(written, [], "no entity may be written when AI is unavailable");
});

function makeAssignmentAiProducers(calls: string[]): { spec2Ai: FillProducer; specWildcardAi: FillProducer } {
  const emptyRun = (id: string) => () => {
    calls.push(id);
    return Promise.resolve({ producerId: id, commitSha: "abc123", intents: [] });
  };
  return {
    spec2Ai: {
      id: "spec-2",
      name: "Specialized AI spec-2",
      coverage: "full",
      produces: ["kind.a"],
      capabilities: ["ai"],
      requiresAi: true,
      run: emptyRun("spec-2"),
    },
    specWildcardAi: {
      id: "spec-wild",
      name: "Wildcard AI spec-wild",
      coverage: "full",
      produces: "*",
      capabilities: ["ai"],
      requiresAi: true,
      run: emptyRun("spec-wild"),
    },
  };
}

function assertAssignmentPlan(producers: FillProducer[]) {
  const plan = buildDagPlan(producers, new Set(["kind.a", "kind.b"]), {
    producerIds: ["spec-1", "spec-2", "spec-wild"],
    kinds: ["kind.a"],
    assignments: { "kind.a": "spec-1" },
    aiAvailable: false,
  });
  assert.equal(plan.diagnostics.filter((d) => d.code === "coverage_conflict").length, 0);
  assert.equal(
    plan.nodes.some((n) => n.kind === "*"),
    false,
  );
  assert.deepEqual(
    plan.nodes.map((n) => n.pluginId),
    ["spec-1"],
  );
  assert.deepEqual(
    plan.producers.map((pr) => pr.id),
    ["spec-1"],
  );
  assert.equal(plan.blockedByAi, undefined);
}

void test("Explicit producerIds resolved by assignments do not re-enter plan as executable '*' nodes", async () => {
  const calls: string[] = [];
  const { ops, written } = makeOps(["kind.a", "kind.b"]);
  const spec1 = makeSpecializedProducer("spec-1", ["kind.a"], calls);
  const { spec2Ai, specWildcardAi } = makeAssignmentAiProducers(calls);
  const producers = [spec1, spec2Ai, specWildcardAi];
  const ids = ["spec-1", "spec-2", "spec-wild"];
  const assignments = { "kind.a": "spec-1" };

  assertAssignmentPlan(producers);

  const svc = createFillService({
    ops,
    producers,
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const report = await svc.run(
    {
      scope: { graphId: "ws-1", subject: "user-1", revision: "1" },
      source: { kind: "git-repo", path: "/repo" },
      producers: ids,
      kinds: ["kind.a"],
      assignments,
    },
    new AbortController().signal,
  );
  assert.equal(report.status, "completed");
  assert.equal(report.nodesWritten, 1);
  assert.equal(calls.filter((c) => c.startsWith("spec-1:")).length, 1);
  assert.equal(calls.filter((c) => c.startsWith("spec-2") || c.startsWith("spec-wild")).length, 0);
  assert.equal(written.length, 1);
});

function entityIntent(ref: string, entityKind: string, title: string) {
  return {
    intent: "entity" as const,
    ref,
    entityKind,
    fields: { title },
    evidence: makeEvidence(),
    validFrom: "2026-12-25T00:00:00.000Z",
  };
}

function makeBarrier(timeline: string[]) {
  let release!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    release = resolve;
  });
  let count = 0;
  return {
    bothStarted,
    enter(id: string) {
      timeline.push(`start:${id}`);
      count += 1;
      if (count === 2) release();
    },
  };
}

function makeChildProducer(timeline: string[]): FillProducer {
  return {
    id: "spec-child",
    name: "Specialized Child",
    coverage: "full",
    produces: ["kind.c"],
    dependsOn: ["spec-a"],
    run: () => {
      timeline.push("start:spec-child", "end:spec-child");
      return Promise.resolve({
        producerId: "spec-child",
        commitSha: "abc123",
        intents: [entityIntent("spec-child:kind.c:1", "kind.c", "C")],
      });
    },
  };
}

function makeParallelMixedProducers(timeline: string[]): FillProducer[] {
  const b = makeBarrier(timeline);
  const specA: FillProducer = {
    id: "spec-a",
    name: "Specialized A",
    coverage: "full",
    produces: ["kind.a"],
    run: async () => {
      b.enter("spec-a");
      await b.bothStarted;
      timeline.push("end:spec-a");
      return { producerId: "spec-a", commitSha: "abc123", intents: [entityIntent("spec-a:kind.a:1", "kind.a", "A")] };
    },
  };
  const agentGap: FillProducer = {
    id: "agent",
    name: "Agent",
    coverage: "gaps",
    capabilities: ["ai", "graph.read"],
    requiresAi: true,
    produces: "*",
    run: async (input) => {
      b.enter("agent");
      await b.bothStarted;
      timeline.push("end:agent");
      const kinds = (input as { kinds?: readonly string[] }).kinds ?? [];
      return {
        producerId: "agent",
        commitSha: "abc123",
        intents: kinds.map((k) => entityIntent(`agent:${k}:1`, k, `${k} by agent`)),
      };
    },
  };
  return [specA, agentGap, makeChildProducer(timeline)];
}

void test("Mixed DAG with mock AI runs independent branches in parallel, waits for dependencies, and writes agent result", async () => {
  const timeline: string[] = [];
  const { ops, written } = makeOps(["kind.a", "kind.b", "kind.c"]);
  const mockAi: Ai = {
    isAvailable: () => Promise.resolve(true),
    open: () => Promise.reject(new Error("should not be called by stub producer")),
  };
  const svc = createFillService({
    ai: mockAi,
    ops,
    producers: makeParallelMixedProducers(timeline),
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });

  const report = await svc.run(
    {
      scope: { graphId: "ws-1", subject: "user-1", revision: "1" },
      source: { kind: "git-repo", path: "/repo" },
      kinds: ["kind.a", "kind.b", "kind.c"],
    },
    new AbortController().signal,
  );
  assert.equal(report.status, "completed");
  assert.equal(report.nodesWritten, 3);
  assert.equal(written.length, 3);
  const nodes = report.nodes ?? [];
  assert.equal(nodes.find((n) => n.pluginId === "spec-a")?.status, "done");
  assert.equal(nodes.find((n) => n.pluginId === "agent")?.status, "done");
  assert.equal(nodes.find((n) => n.pluginId === "spec-child")?.status, "done");
  const firstEnd = Math.min(timeline.indexOf("end:spec-a"), timeline.indexOf("end:agent"));
  assert.ok(timeline.indexOf("start:spec-a") < firstEnd);
  assert.ok(timeline.indexOf("start:agent") < firstEnd);
  assert.ok(timeline.indexOf("end:spec-a") < timeline.indexOf("start:spec-child"));
});

void test("Explicit producerIds including general agent do not add * node or block when kinds are fully covered", async () => {
  const calls: string[] = [];
  const { ops, written } = makeOps(["kind.a", "kind.b"]);
  const svc = createFillService({
    ops,
    producers: [makeSpecializedProducer("spec-a", ["kind.a"], calls), makeGapProducer("agent", calls)],
    lifecycle: new AbortController().signal,
    now: () => "2026-12-25T00:00:00.000Z",
    readTools: [],
  });
  const plan = await svc.planAsync(["spec-a", "agent"], "ws-1", ["kind.a"]);
  assert.equal(plan.blockedByAi, undefined, "fully covered specialized plan must not be blocked by unused gap agent");
  assert.equal(
    plan.nodes.some((n) => n.kind === "*" || n.pluginId === "agent"),
    false,
  );
  assert.deepEqual(
    plan.nodes.map((n) => n.pluginId),
    ["spec-a"],
  );
  assert.deepEqual(
    plan.producers.map((p) => p.id),
    ["spec-a"],
  );
  const report = await svc.run(
    {
      scope: { graphId: "ws-1", subject: "user-1", revision: "1" },
      source: { kind: "git-repo", path: "/repo" },
      producers: ["spec-a", "agent"],
      kinds: ["kind.a"],
    },
    new AbortController().signal,
  );
  assert.equal(report.status, "completed");
  assert.equal(report.nodesWritten, 1);
  assert.equal(calls.filter((c) => c.startsWith("spec-a:")).length, 1);
  assert.equal(calls.filter((c) => c.startsWith("agent:")).length, 0);
  assert.equal(written.length, 1);
});
