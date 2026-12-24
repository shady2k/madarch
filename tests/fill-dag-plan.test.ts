import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { FillPlanEvent, FillProducer } from "../packages/contracts/fill/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { buildDagPlan, zeroCounters } from "../packages/fill-plan/src/index.ts";
import { assertAiMutationAllowed, createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

const ev = {
  source: "repo",
  path: "a.md",
  lineStart: 1,
  lineEnd: 1,
  commitSha: "abc123",
  digest: "d1",
  verifiedAt: "2026-12-25T00:00:00.000Z",
};

function mockOps(schemas: Record<string, Record<string, unknown>>): Operations {
  const list = Object.keys(schemas).flatMap((k) => [`${k}.upsert`, `${k}.schema`, `${k}.resolve`]);
  return {
    list: () => list,
    describe: (name) => {
      const pfx = name.replace(/\.(upsert|schema|resolve)$/, "");
      return schemas[pfx]
        ? { name, owner: pfx, description: name, permission: "graph.write", entityKind: pfx }
        : undefined;
    },
    invoke: (name) => {
      if (name.endsWith(".schema")) {
        const pfx = name.slice(0, -7);
        return Promise.resolve(schemas[pfx] ?? {});
      }
      if (name.endsWith(".resolve")) return Promise.resolve({});
      return Promise.resolve({ outcome: "committed", value: { entity: { id: "id-1" }, unchanged: false } });
    },
  };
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
  assert.deepEqual(plan.blockedByAi.nodeIds, ["ai-step:kind.b:source"]);
  assert.match(plan.blockedByAi.message, /ai-step:kind\.b:source/);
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
      "kind.child": { keyEdge: { relationType: "owned-by", target: "kind.owner", optional: false } },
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
      "kind.child": { keyEdge: { relationType: "owned-by", target: "kind.owner", optional: false } },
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
