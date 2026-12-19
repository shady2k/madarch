import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

function runApp(args: string[], extra: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.MADARCH_PG_URL;
  if (!("MADARCH_GRAPH" in extra)) delete env.MADARCH_GRAPH;
  if (!("MADARCH_HOST_ACCESS" in extra)) delete env.MADARCH_HOST_ACCESS;
  const res = spawnSync(process.execPath, ["apps/madarch/src/main.ts", ...args], { env, encoding: "utf8" });
  return { status: res.status, output: JSON.parse(res.stdout.trim()) as unknown };
}

void test("app memory graph mode keeps default empty start and fails closed without host grants", () => {
  assert.deepEqual(runApp(["list"], {}), { status: 0, output: [] });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory" }), { status: 0, output: [] });
  assert.deepEqual(runApp(["describe", "graph.read"], { MADARCH_GRAPH: "memory" }), {
    status: 1,
    output: { error: "Operation not found" },
  });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: "{invalid" }), {
    status: 0,
    output: [],
  });
  const readOnly = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g1",
    revision: "1",
    permissions: ["graph.read"],
  });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: readOnly }), {
    status: 0,
    output: ["graph.read"],
  });
  assert.deepEqual(runApp(["describe", "graph.apply"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: readOnly }), {
    status: 1,
    output: { error: "Operation not found" },
  });
});

void test("app memory graph mode runs list, describe, and invoke with explicit host grants", () => {
  const full = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g1",
    revision: "1",
    permissions: ["graph.read", "graph.apply"],
  });
  const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: full };
  assert.deepEqual(runApp(["list"], env), { status: 0, output: ["graph.read", "graph.apply"] });
  const described = runApp(["describe", "graph.read"], env);
  assert.equal(described.status, 0);
  assert.equal((described.output as { name: string }).name, "graph.read");
  assert.deepEqual(runApp(["invoke", "graph.read", "{}"], env), { status: 0, output: { items: [] } });
  const payload = JSON.stringify({
    requestId: "r1",
    changes: [{ kind: "support", value: { id: "j1", fact: "f1", validFrom: "2026-01-01T00:00:00Z" } }],
  });
  assert.deepEqual(runApp(["invoke", "graph.apply", payload], env), { status: 0, output: { outcome: "committed" } });
});
