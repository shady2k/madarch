import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eventLog, eventLogAppended } from "../../packages/contracts/event-log/src/index.ts";
import { operationReceipts } from "../../packages/contracts/operation-receipt/src/index.ts";
import { platformEvents, queue } from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import type { Disposable, Plugin, PluginContext, ServiceToken } from "../../packages/plugin-api/src/index.ts";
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

async function cycleConsumer<T>(
  dep: ServiceToken<T>,
  live: T,
  consumer: Plugin,
  provided: ServiceToken<unknown>,
  label: string,
): Promise<void> {
  let gateCtx: PluginContext | undefined;
  let drop: Disposable | undefined;
  const gate: Plugin = {
    manifest: { version: "0.1.0", id: "pg-gate", requires: [], provides: [dep] },
    setup(ctx) {
      gateCtx = ctx;
      drop = ctx.provide(dep, live);
    },
  };
  const kernel = createKernel({
    plugins: [gate, consumer],
    grants: {
      "pg-gate": { provide: [dep] },
      [consumer.manifest.id]: { read: [dep], provide: [provided] },
    },
  });
  await assertRevokeRestore(
    kernel,
    consumer.manifest.id,
    dep,
    () => drop?.(),
    () => {
      drop = gateCtx?.provide(dep, live);
      return drop;
    },
    label,
    5000,
  );
}

async function withLiveService<T>(
  appName: string,
  token: ServiceToken<T>,
  fn: (live: T) => Promise<void>,
  enableEventLog = false,
): Promise<void> {
  const pg = createPostgres({
    connectionString: PG_URL,
    max: 2,
    applicationName: appName,
    ...(enableEventLog ? { eventLog: true } : {}),
  });
  const grants = enableEventLog
    ? { postgres: { read: [platformEvents], provide: [storage, { ...eventLog, extensions: [eventLogAppended] }] } }
    : PG_GRANTS;
  const pgKernel = createKernel({ plugins: [pg], grants });
  try {
    await pgKernel.start();
    await pgKernel.use(token, fn);
  } finally {
    await pgKernel.stop();
  }
}

const verifyLiveConsumerCycle = () =>
  withLiveService(
    "madarch_iso_boot_cycle",
    eventLog,
    (live) =>
      cycleConsumer(
        eventLog,
        live,
        createPostgresOperationReceipts(),
        operationReceipts,
        "plugins/storage/operation-receipts (live pg)",
      ),
    true,
  );

const verifyPgBossCycle = () =>
  withLiveService("madarch_iso_boot_pgboss", storage, (live) =>
    cycleConsumer(storage, live, createPgBossQueue(), queue, "plugins/queue/pg-boss (live pg)"),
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
