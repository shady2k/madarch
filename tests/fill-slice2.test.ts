import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ai } from "../packages/contracts/ai/src/index.ts";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { buildDagPlan } from "../packages/fill-plan/src/index.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

function makeOps(writableKinds: readonly string[], owners: Record<string, string> = {}) {
  const written: Array<{ op: string; input: unknown }> = [];
  const list = writableKinds.flatMap((k) => [`${k}.upsert`, `${k}.schema`, `${k}.resolve`]);
  const ops: Operations = {
    list: () => list,
    describe: (name) => {
      const pfx = name.replace(/\.(upsert|schema|resolve)$/, "");
      return writableKinds.includes(pfx)
        ? { name, owner: pfx, description: name, permission: "graph.write", entityKind: pfx }
        : undefined;
    },
    invoke: (name, input) => {
      if (name.endsWith(".schema")) {
        const kind = name.slice(0, -".schema".length);
        const owner = owners[kind];
        return Promise.resolve({
          kind,
          prefix: kind,
          ...(owner ? { keyEdge: { type: "belongs_to", target: owner, requiredForFill: true } } : {}),
        });
      }
      if (name.endsWith(".resolve")) return Promise.resolve({});
      if (name.endsWith(".upsert")) {
        written.push({ op: name, input });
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
    (err: unknown) => err instanceof Error && /agent:kind\.b/.test(err.message) && /CLI\/MCP/.test(err.message),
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
  const mockAi = {
    isAvailable: () => Promise.resolve(true),
    open: () => Promise.reject(new Error("should not be called by stub producer")),
  } as unknown as Ai;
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
