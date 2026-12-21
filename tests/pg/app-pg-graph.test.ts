import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PG_URL } from "./pg-helpers.ts";

function runApp(args: string[], extra: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.MADARCH_PG_URL;
  delete env.MADARCH_GRAPH;
  delete env.MADARCH_HOST_ACCESS;
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined) env[k] = v;
  }
  const res = spawnSync(process.execPath, ["apps/madarch/src/main.ts", ...args], { env, encoding: "utf8" });
  return { status: res.status, stdout: res.stdout.trim() };
}

void test("app persists graph data across process restarts on PostgreSQL and enforces fail-closed readHost", () => {
  const wid = `app_pg_${String(Date.now())}`;
  const full = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: wid,
    revision: "1",
    permissions: ["graph.read", "graph.apply"],
  });
  const readOnly = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: wid,
    revision: "1",
    permissions: ["graph.read"],
  });
  const denied = runApp(["list"], { MADARCH_PG_URL: PG_URL });
  assert.equal(denied.status, 0);
  assert.deepEqual(JSON.parse(denied.stdout), []);

  const payload = JSON.stringify({
    requestId: "r-persist-1",
    changes: [{ kind: "support", value: { id: "j-persist", fact: { ok: true }, validFrom: "2026-01-01T00:00:00Z" } }],
  });
  const writeRes = runApp(["invoke", "graph.apply", payload], { MADARCH_PG_URL: PG_URL, MADARCH_HOST_ACCESS: full });
  assert.equal(writeRes.status, 0);
  assert.deepEqual(JSON.parse(writeRes.stdout), { outcome: "committed" });

  const readRes = runApp(["invoke", "graph.read", "{}"], { MADARCH_PG_URL: PG_URL, MADARCH_HOST_ACCESS: readOnly });
  assert.equal(readRes.status, 0);
  const parsed = JSON.parse(readRes.stdout) as { items: Array<{ id: string; fact: { ok: boolean } }> };
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0]?.id, "j-persist");
  assert.deepEqual(parsed.items[0].fact, { ok: true });

  const applyDenied = runApp(["invoke", "graph.apply", payload], {
    MADARCH_PG_URL: PG_URL,
    MADARCH_HOST_ACCESS: readOnly,
  });
  assert.equal(applyDenied.status, 1);
});

void test("app rejects conflicting MADARCH_PG_URL + MADARCH_GRAPH=memory and never falls back on broken DSN", () => {
  const conflict = runApp(["list"], { MADARCH_PG_URL: PG_URL, MADARCH_GRAPH: "memory" });
  assert.equal(conflict.status, 1);
  assert.match(conflict.stdout, /Cannot combine MADARCH_PG_URL with MADARCH_GRAPH=memory/);

  const full = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "bad-dsn",
    revision: "1",
    permissions: ["graph.read", "graph.apply"],
  });
  const broken = runApp(["list"], {
    MADARCH_PG_URL: "postgres://invalid:invalid@127.0.0.1:1/none",
    MADARCH_HOST_ACCESS: full,
  });
  assert.equal(broken.status, 1);

  const empty = runApp(["list"], {});
  assert.equal(empty.status, 0);
  assert.deepEqual(JSON.parse(empty.stdout), []);
});
