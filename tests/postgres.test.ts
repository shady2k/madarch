import { type GraphValue } from "../packages/contracts/graph/src/index.ts";
import { withAppServer } from "../test-support/app-server.ts";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { serveTest } from "./cli-timeout.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { storage } from "../packages/contracts/storage/src/index.ts";
import type { Storage } from "../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../plugins/storage/postgres/src/index.ts";

void test("empty start without DSN is live, not ready, and stops cleanly", async () => {
  const kernel = createKernel();
  await kernel.start();
  assert.deepEqual(kernel.health(), { live: true, ready: false });
  await assert.rejects(
    kernel.use(storage, () => Promise.resolve("nope")),
    /Kernel is not ready/,
  );
  await kernel.stop();
  assert.deepEqual(kernel.health(), { live: false, ready: false });
});

serveTest("app entrypoint keeps empty start without MADARCH_PG_URL and ignores DATABASE_URL", async () => {
  await withAppServer({ DATABASE_URL: "postgres://invalid:invalid@127.0.0.1:1/none" }, async ({ origin, status }) => {
    assert.deepEqual(status(), { live: true, ready: true });
    const plugins = (await (await fetch(`${origin}/api/plugins`)).json()) as { id: string }[];
    assert.ok(!plugins.some(({ id }) => id === "postgres"));
  });
});

serveTest("compiled app reports release and contract versions separately", async () => {
  await withAppServer(
    {},
    async ({ origin }) => {
      const response = await fetch(`${origin}/api/plugins`);
      assert.equal(response.status, 200);
      const plugins = (await response.json()) as {
        id: string;
        version: string;
        provides: GraphValue[];
        status: string;
      }[];
      const workspace = plugins.find(({ id }) => id === "workspace-storage");
      assert.deepEqual(workspace, {
        id: "workspace-storage",
        version: "0.1.0",
        requires: [],
        provides: [{ name: "workspace.state", version: "1.0.0" }],
        status: "active",
      });
    },
    { compiled: true },
  );
});

void test("postgres plugin declares exact manifest without optional dependencies", () => {
  const plugin = createPostgres({ connectionString: "postgres://invalid:invalid@127.0.0.1:1/none" });
  assert.deepEqual(plugin.manifest, {
    id: "postgres",
    version: "0.1.0",
    requires: [],
    provides: [storage],
  });
  assert.equal("optional" in plugin.manifest, false);
});

void test("storage contract exposes typed driver-independent tx without unknown or driver types", () => {
  const src = fs.readFileSync(path.resolve("packages/contracts/storage/src/index.ts"), "utf8");
  assert.doesNotMatch(src, /\btx\s*:\s*unknown\b/);
  assert.doesNotMatch(src, /\b(pg|drizzle|PgTransaction|NodePgTransaction|PoolClient)\b/i);
  assert.match(src, /\bquery\s*\(/);
  type TxA = Parameters<Parameters<Storage["transaction"]>[1]>[0];
  type TxB = Parameters<Parameters<Storage["migrate"]>[2]>[0];
  const checkSame = (a: TxA): TxB => a;
  assert.equal(typeof checkSame, "function");
});

void test("startup connection failure does not publish storage and leaves kernel clean", async () => {
  const kernel = createKernel({
    plugins: [
      createPostgres({
        connectionString: "postgres://invalid:invalid@127.0.0.1:1/none",
        connectionTimeoutMillis: 300,
      }),
    ],
  });
  await assert.rejects(kernel.start());
  await assert.rejects(
    kernel.use(storage, () => Promise.resolve("nope")),
    /Kernel is not ready/,
  );
  await kernel.stop();
});
