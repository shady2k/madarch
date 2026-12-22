import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { operationReceipts } from "../../packages/contracts/operation-receipt/src/index.ts";
import { queue } from "../../packages/contracts/queue/src/index.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import type { Disposable, Plugin, PluginContext } from "../../packages/plugin-api/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { createPostgresOperationReceipts } from "../../plugins/storage/operation-receipts/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { assertRevokeRestore, snapOf, statesOf } from "../plugin-isolated-boot-support.ts";
import { NO_ABORT, PG_GRANTS, PG_URL } from "./pg-helpers.ts";

async function verifyActiveDisposed(): Promise<void> {
  const plugin = createPostgres({ connectionString: PG_URL, max: 1, applicationName: "madarch_iso_boot" });
  const kernel = createKernel({ plugins: [plugin], grants: PG_GRANTS });
  try {
    await kernel.start();
    assert.deepEqual(snapOf(kernel, "postgres"), {
      id: "postgres",
      state: "active",
      missingRequires: undefined,
      errors: undefined,
    });
    assert.equal(kernel.health().ready, true);
    await kernel.use(storage, async (svc) => {
      const res = await svc.transaction(NO_ABORT(), async (tx) => (await tx.query("SELECT 1 AS ok")).rows[0]?.ok);
      assert.equal(res.outcome, "committed");
      assert.equal(res.value, 1);
    });
  } finally {
    await kernel.stop();
  }
  assert.deepEqual(snapOf(kernel, "postgres"), {
    id: "postgres",
    state: "disposed",
    missingRequires: undefined,
    errors: undefined,
  });
  assert.equal(kernel.health().ready, false);
  assert.deepEqual(statesOf(kernel, "postgres"), ["loading", "active", "unloading", "disposed"]);
}

async function cycleConsumer(live: Storage, consumer: Plugin, provided: string, label: string): Promise<void> {
  let gateCtx: PluginContext | undefined;
  let drop: Disposable | undefined;
  const gate: Plugin = {
    manifest: { id: "pg-gate", requires: [], provides: [storage.name] },
    setup(ctx) {
      gateCtx = ctx;
      drop = ctx.provide(storage, live);
    },
  };
  const kernel = createKernel({
    plugins: [gate, consumer],
    grants: {
      "pg-gate": { provide: [storage.name] },
      [consumer.manifest.id]: { read: [storage.name], provide: [provided] },
    },
  });
  await assertRevokeRestore(
    kernel,
    consumer.manifest.id,
    storage.name,
    () => drop?.(),
    () => {
      drop = gateCtx?.provide(storage, live);
      return drop;
    },
    label,
    5000,
  );
}

async function withLiveStorage(appName: string, fn: (live: Storage) => Promise<void>): Promise<void> {
  const pg = createPostgres({ connectionString: PG_URL, max: 2, applicationName: appName });
  const pgKernel = createKernel({ plugins: [pg], grants: PG_GRANTS });
  try {
    await pgKernel.start();
    await pgKernel.use(storage, fn);
  } finally {
    await pgKernel.stop();
  }
}

const verifyLiveConsumerCycle = () =>
  withLiveStorage("madarch_iso_boot_cycle", (live) =>
    cycleConsumer(
      live,
      createPostgresOperationReceipts(),
      operationReceipts.name,
      "plugins/storage/operation-receipts (live pg)",
    ),
  );

const verifyPgBossCycle = () =>
  withLiveStorage("madarch_iso_boot_pgboss", (live) =>
    cycleConsumer(live, createPgBossQueue(), queue.name, "plugins/queue/pg-boss (live pg)"),
  );

async function verifyGrantRejection(): Promise<void> {
  const plugin = createPostgres({ connectionString: "postgres://127.0.0.1:1/unused" });
  const noGrant = createKernel({ plugins: [plugin], grants: {} });
  try {
    await assert.rejects(() => noGrant.start(), { name: "Error", message: /^Unauthorized plugin: postgres$/ });
  } finally {
    await noGrant.stop();
  }
  const noProvide = createKernel({ plugins: [plugin], grants: { postgres: { read: [], provide: [] } } });
  try {
    await assert.rejects(() => noProvide.start(), {
      name: "Error",
      message: /^Unauthorized provide service: storage@1$/,
    });
  } finally {
    await noProvide.stop();
  }
}

void describe("isolated postgres plugin boot", () => {
  void it(
    "starts cleanly with grants against disposable PostgreSQL and transitions active -> unloading -> disposed",
    verifyActiveDisposed,
  );
  void it(
    "cycles a live PostgreSQL storage consumer through active -> unloading -> pending -> active -> disposed",
    verifyLiveConsumerCycle,
  );
  void it(
    "cycles pg-boss isolated on disposable PostgreSQL through active -> unloading -> pending -> active -> disposed",
    { timeout: 15000 },
    verifyPgBossCycle,
  );
  void it("fails closed without host grants before opening a connection", verifyGrantRejection);
});
