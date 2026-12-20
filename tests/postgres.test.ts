import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CLI_PROCESS_TIMEOUT_MS, cliTest } from "./cli-timeout.ts";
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

cliTest("app entrypoint keeps empty start without MADARCH_PG_URL and ignores DATABASE_URL", () => {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: "postgres://invalid:invalid@127.0.0.1:1/none" };
  delete env.MADARCH_PG_URL;
  const out = execFileSync(process.execPath, ["apps/madarch/src/main.ts", "status"], {
    env,
    encoding: "utf8",
    timeout: CLI_PROCESS_TIMEOUT_MS,
  });
  const health = JSON.parse(out.trim()) as { live: boolean; ready: boolean };
  assert.equal(health.live, true);
  assert.equal(health.ready, true);
});

void test("postgres plugin declares exact manifest without optional dependencies", () => {
  const plugin = createPostgres({ connectionString: "postgres://invalid:invalid@127.0.0.1:1/none" });
  assert.deepEqual(plugin.manifest, {
    id: "postgres",
    requires: [],
    provides: ["storage"],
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
