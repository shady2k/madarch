import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { storage } from "../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../plugins/postgres/src/index.ts";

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

void test("app entrypoint keeps empty start without MADARCH_PG_URL and ignores DATABASE_URL", () => {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: "postgres://invalid:invalid@127.0.0.1:1/none" };
  delete env.MADARCH_PG_URL;
  const out = execFileSync(process.execPath, ["apps/madarch/src/main.ts"], { env, encoding: "utf8" });
  assert.match(out, /live:\s*true/);
  assert.match(out, /ready:\s*false/);
});

void test("postgres plugin declares exact manifest without optional dependencies", () => {
  const plugin = createPostgres({ connectionString: "postgres://invalid:invalid@127.0.0.1:1/none" });
  assert.deepEqual(plugin.manifest, {
    id: "postgres",
    requires: [],
    provides: ["storage.v1"],
  });
  assert.equal("optional" in plugin.manifest, false);
});

void test("startup connection failure does not publish storage.v1 and leaves kernel clean", async () => {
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
