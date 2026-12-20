import fs from "node:fs";
import os from "node:os";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
    value: { status: string; nodesWritten: number; edgesWritten: number };
  };
  assert.equal(report.outcome, "committed");
  assert.equal(report.value.status, "completed");
  assert.ok(report.value.nodesWritten > 0 && report.value.edgesWritten > 0);
}
void test("apps/madarch fills from a real madarch repository fragment and respects MADARCH_FILL_DISABLED", () => {
  const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS, MADARCH_FILL_DISABLED: "markdown" };
  const listed = runApp(["list"], env);
  assert.equal(listed.status, 0);
  for (const name of ["fill.producers", "fill.plan", "fill.run", "fill.status"])
    assert.ok((listed.output as string[]).includes(name), `expected ${name}`);
  const producers = runApp(["invoke", "fill.producers", "{}"], env);
  assert.equal(producers.status, 0);
  const items = (producers.output as { items: Array<{ id: string; produces: string[] }> }).items;
  assert.deepEqual(
    items.map((item) => item.id),
    ["repo", "db-schema"],
  );
  assert.ok(items.flatMap((item) => item.produces).every((k) => k.includes(".")));
  assertFragmentRun(env);
});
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

void test("apps/madarch runs the configured executable agent through fill.run", { timeout: 20_000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-agent-cli-"));
  try {
    const runner = path.join(dir, "runner");
    const response = JSON.stringify({ tokens: 1, proposals: [], status: "partial" });
    fs.writeFileSync(
      runner,
      `#!/bin/sh
cat >/dev/null
echo '${response}'
`,
      { mode: 0o700 },
    );
    const env = {
      MADARCH_GRAPH: "memory",
      MADARCH_HOST_ACCESS: FILL_ACCESS,
      MADARCH_FILL_DISABLED: "",
      MADARCH_FILL_AGENT_RUNNER: runner,
    };
    const ran = runApp(
      [
        "invoke",
        "fill.run",
        JSON.stringify({
          producers: ["agent"],
          budget: { timeoutMs: 2000 },
          source: { kind: "directory", path: dir },
        }),
      ],
      env,
    );
    assert.equal(ran.status, 0);
    const report = ran.output as { value: { status: string; problems: { producerId: string; message: string }[] } };
    assert.equal(report.value.status, "partial", JSON.stringify(report.value.problems));
    assert.deepEqual(report.value.problems, [{ producerId: "agent", message: "Agent reported unresolved gaps" }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
