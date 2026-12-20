import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const FILL_ENTITIES = ["repository", "directory", "file", "module", "symbol", "person", "database", "table"];
const FILL_ACCESS = JSON.stringify({
  principal: { id: "alice" },
  workspaceId: "madarch-fill-e2e",
  revision: "1",
  permissions: ["graph.read", "fill.read", "fill.write", ...FILL_ENTITIES.flatMap((p) => [`${p}.read`, `${p}.write`])],
});
function runApp(args: string[], extra: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.MADARCH_PG_URL;
  const res = spawnSync(process.execPath, ["apps/madarch/src/main.ts", ...args], { env, encoding: "utf8" });
  return { status: res.status, output: JSON.parse(res.stdout.trim()) as unknown };
}
function assertFragmentRun(env: Record<string, string>): void {
  const payload = JSON.stringify({
    source: { kind: "git-repo", path: path.resolve("."), include: ["plugins/storage/graph"] },
    requestId: "madarch-fragment",
  });
  const ran = runApp(["invoke", "fill.run", payload], env);
  assert.equal(ran.status, 0);
  const report = ran.output as {
    outcome: string;
    value: { status: string; nodesWritten: number; edgesWritten: number; producers: { producerId: string }[] };
  };
  assert.equal(report.outcome, "committed");
  assert.equal(report.value.status, "completed");
  assert.ok(report.value.nodesWritten > 0 && report.value.edgesWritten > 0);
  assert.ok(report.value.producers.every((p) => p.producerId !== "agent"));
}
void test(
  "apps/madarch fills deterministically by default and respects MADARCH_FILL_DISABLED",
  { timeout: 20_000 },
  () => {
    const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS, MADARCH_FILL_DISABLED: "markdown" };
    const listed = runApp(["list"], env);
    assert.equal(listed.status, 0);
    for (const name of ["fill.producers", "fill.plan", "fill.run", "fill.status"])
      assert.ok((listed.output as string[]).includes(name), `expected ${name}`);
    const producers = runApp(["invoke", "fill.producers", "{}"], env);
    assert.equal(producers.status, 0);
    const items = (producers.output as { items: Array<{ id: string; produces: string[] | "*" }> }).items;
    assert.deepEqual(
      items.map((item) => item.id),
      ["repo", "db-schema", "agent"],
    );
    const plan = runApp(["invoke", "fill.plan", "{}"], env);
    const steps = (plan.output as { steps: Array<{ id: string }> }).steps;
    assert.deepEqual(
      steps.map((s) => s.id),
      ["repo", "db-schema"],
    );
    assertFragmentRun(env);
  },
);
void test("apps/madarch hides fill operations without fill.read permission", () => {
  const noFill = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g-no-fill",
    revision: "1",
    permissions: ["graph.read"],
  });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: noFill }), {
    status: 0,
    output: ["graph.read", "graph.counts", "graph.schema", "graph.search", "graph.show", "graph.text"],
  });
});

void test("apps/madarch rejects explicit agent fill when ai.use or workspace profile is absent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-agent-cli-"));
  try {
    const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS, MADARCH_FILL_DISABLED: "" };
    const ran = runApp(
      ["invoke", "fill.run", JSON.stringify({ producers: ["agent"], source: { kind: "directory", path: dir } })],
      env,
    );
    assert.equal(ran.status, 0);
    const report = ran.output as { value: { status: string; problems: { producerId: string; message: string }[] } };
    assert.equal(report.value.status, "failed");
    assert.match(report.value.problems[0]?.message ?? "", /ai\.use|disabled/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
