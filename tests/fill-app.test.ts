import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

const FILL_ACCESS = JSON.stringify({
  principal: { id: "alice" },
  workspaceId: "madarch-fill-e2e",
  revision: "1",
  permissions: ["graph.read", "fill.read", "fill.write"],
});

function runApp(args: string[], extra: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.MADARCH_PG_URL;
  const res = spawnSync(process.execPath, ["apps/madarch/src/main.ts", ...args], { env, encoding: "utf8" });
  return { status: res.status, output: JSON.parse(res.stdout.trim()) as unknown };
}

void test("apps/madarch fills from a real madarch repository fragment and respects MADARCH_FILL_DISABLED", () => {
  const repoRoot = path.resolve(".");
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_HOST_ACCESS: FILL_ACCESS,
    MADARCH_FILL_DISABLED: "markdown",
  };
  const listed = runApp(["list"], env);
  assert.equal(listed.status, 0);
  const ops = listed.output as string[];
  for (const name of ["fill.producers", "fill.plan", "fill.run", "fill.status"]) {
    assert.ok(ops.includes(name), `expected ${name}`);
  }
  const producers = runApp(["invoke", "fill.producers", "{}"], env);
  assert.equal(producers.status, 0);
  const ids = (producers.output as { items: Array<{ id: string }> }).items.map((item) => item.id);
  assert.deepEqual(ids, ["repo", "db-schema"]);

  const runPayload = JSON.stringify({
    source: {
      kind: "git-repo",
      path: repoRoot,
      include: ["plugins/storage/graph"],
    },
    requestId: "madarch-fragment",
  });
  const ran = runApp(["invoke", "fill.run", runPayload], env);
  assert.equal(ran.status, 0);
  const report = ran.output as {
    outcome: string;
    value: { status: string; nodesWritten: number; edgesWritten: number };
  };
  assert.equal(report.outcome, "committed");
  assert.equal(report.value.status, "completed");
  assert.ok(report.value.nodesWritten > 0);
  assert.ok(report.value.edgesWritten > 0);
});

void test("apps/madarch hides fill operations without fill.read permission", () => {
  const noFill = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g-no-fill",
    revision: "1",
    permissions: ["graph.read"],
  });
  const listed = runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: noFill });
  assert.deepEqual(listed, {
    status: 0,
    output: ["graph.read", "graph.schema", "graph.search", "graph.show", "graph.text"],
  });
});
