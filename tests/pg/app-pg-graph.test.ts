import { type GraphValue } from "../../packages/contracts/graph/src/index.ts";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PG_URL } from "./pg-helpers.ts";
import { access, bin, withApp, withAppHome } from "./app-server.ts";

void test(
  "server persists graph data on PostgreSQL across restarts and honors read-only host access",
  { timeout: 60000 },
  () =>
    withAppHome(async (home) => {
      const wid = crypto.randomUUID();
      const payload = {
        requestId: "persist",
        changes: [{ kind: "support", value: { id: "saved", fact: { ok: true }, validFrom: "2026-01-01T00:00:00Z" } }],
      };
      await withApp(
        async ({ post }) => {
          assert.equal(
            (await post("workspace.create", { id: wid, name: wid, template: "product-management" })).status,
            200,
          );
          const res = await post("graph.apply", payload);
          assert.equal(res.status, 200);
          assert.deepEqual(await res.json(), { value: { outcome: "committed" } });
        },
        { MADARCH_HOME: home },
      );
      await withApp(
        async ({ post }) => {
          const res = await post("graph.read", {});
          assert.equal(res.status, 200);
          const data = (await res.json()) as { value: { items: { id: string; fact: GraphValue }[] } };
          assert.deepEqual(
            data.value.items.map(({ id, fact }) => ({ id, fact })),
            [{ id: "saved", fact: { ok: true } }],
          );
          assert.equal((await post("graph.apply", payload)).status, 404);
        },
        { MADARCH_HOME: home, MADARCH_HOST_ACCESS: access(wid, ["graph.read"]) },
      );
      await invalidHost();
    }),
);

void test("serve rejects conflicting graph configuration and never falls back on broken DSN", () => {
  const run = (pg: string, graph: string) =>
    spawnSync(bin[0] ?? "", ["serve", "--no-open"], {
      env: { ...process.env, MADARCH_PG_URL: pg, MADARCH_GRAPH: graph },
      encoding: "utf8",
      timeout: 15000,
    });
  const conflict = run(PG_URL, "memory");
  assert.equal(conflict.status, 1);
  assert.match(conflict.stdout, /Cannot combine MADARCH_PG_URL with MADARCH_GRAPH=memory/);
  assert.equal(run("postgres://invalid:invalid@127.0.0.1:1/none", "").status, 1);
});

function invalidHost() {
  return withApp(
    async ({ origin }) => {
      assert.deepEqual(await (await fetch(origin + "/api/operations")).json(), []);
    },
    { MADARCH_HOST_ACCESS: "invalid" },
  );
}
