import { MigrationChecksumMismatchError } from "../../packages/contracts/storage/src/index.ts";
import { execFileSync } from "node:child_process";
import net from "node:net";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { gate, NO_ABORT, PG_GRANTS, PG_URL, queryCount, withStorage } from "./pg-helpers.ts";

type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];

function ctorName(value: unknown): string {
  const proto: unknown = typeof value === "object" && value !== null ? Object.getPrototypeOf(value) : null;
  const ctor: unknown =
    typeof proto === "object" && proto !== null && "constructor" in proto ? proto.constructor : null;
  return typeof ctor === "function" ? ctor.name : "";
}

function assertNarrowTx(tx: StorageTx): void {
  assert.deepEqual(Object.keys(tx), ["query"]);
  assert.equal(ctorName(tx), "Object");
  for (const forbidden of ["execute", "session", "release"]) assert.equal(forbidden in tx, false);
}

const countConnections = (appName: string): Promise<number> =>
  queryCount("SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE application_name = $1", [appName]);

async function waitForActiveQuery(appName: string): Promise<void> {
  const deadline = Date.now() + 5000;
  const sql =
    "SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE application_name = $1 AND state = $2 AND query LIKE $3";
  while (Date.now() < deadline) {
    if ((await queryCount(sql, [appName, "active", "%pg_sleep%"])) >= 1) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for active pg_sleep query");
}

function pgErrorPacket(message: string): Buffer {
  const body = Buffer.from(`SERROR\0CXX000\0M${message}\0\0`, "utf8");
  const err = Buffer.alloc(5 + body.length);
  err[0] = 0x45;
  err.writeInt32BE(4 + body.length, 1);
  body.copy(err, 5);
  return Buffer.concat([err, Buffer.from([0x5a, 0, 0, 0, 5, 0x49])]);
}

async function startProbeFailProxy(): Promise<{ url: string; close: () => Promise<void> }> {
  const [target, packet, sockets] = [new URL(PG_URL), pgErrorPacket("startup-probe-fail"), new Set<net.Socket>()];
  const [upHost, upPort] = [target.hostname, Number(target.port) || 5432];
  const server = net.createServer((client) => {
    const upstream = net.connect(upPort, upHost);
    sockets.add(client);
    sockets.add(upstream);
    client.on("data", (chunk: Buffer) => (chunk[0] === 0x51 ? client.write(packet) : upstream.write(chunk)));
    upstream.pipe(client);
    client.on("close", () => upstream.end());
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  target.hostname = "127.0.0.1";
  target.port = String(addr.port);
  return {
    url: target.toString(),
    close: async () => {
      for (const sock of sockets) sock.destroy();
      await new Promise<void>((res) => {
        server.close(() => {
          res();
        });
      });
    },
  };
}

void test("transaction runs in READ COMMITTED, rolls back on error, closes tx, and closes pool", async () => {
  const [appName, tbl] = [`madarch_a6_tx_${String(Date.now())}`, `a6_tx_${String(Date.now())}`];
  await withStorage(appName, 1, async (svc) => {
    let leakedTx: StorageTx | undefined;
    const iso = await svc.transaction(NO_ABORT(), async (tx) => {
      assertNarrowTx(tx);
      leakedTx = tx;
      await tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`);
      await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [1]);
      return (await tx.query("SHOW transaction_isolation")).rows[0]?.transaction_isolation;
    });
    assert.equal(iso.outcome, "committed");
    assert.equal(iso.value, "read committed");
    assert.ok(leakedTx);
    await assert.rejects(leakedTx.query("SELECT 1"), /Transaction is closed/);
    const failed = await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [2]);
      throw new Error("boom-rollback");
    });
    assert.equal(failed.outcome, "rolled_back");
    assert.match(String(failed.cause), /boom-rollback/);
    const rows = await svc.transaction(NO_ABORT(), async (tx) => {
      const res = await tx.query(`SELECT id FROM ${tbl} ORDER BY id`);
      await tx.query(`DROP TABLE ${tbl}`);
      return res.rows;
    });
    assert.equal(rows.outcome, "committed");
    assert.deepEqual(rows.value, [{ id: 1 }]);
  });
  assert.equal(await countConnections(appName), 0);
});

async function runQueueAbort(svc: Storage, tbl: string): Promise<void> {
  const queued = new AbortController();
  const [held, entered] = [gate(), gate()];
  const holder = svc.transaction(NO_ABORT(), async (tx) => {
    await tx.query("SELECT 1");
    entered.resolve();
    await held.promise;
  });
  await entered.promise;
  const queuedTx = svc.transaction(queued.signal, (tx) => tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [20]));
  queued.abort(new Error("cancel-in-queue"));
  const qRes = await queuedTx;
  assert.equal(qRes.outcome, "rolled_back");
  assert.match(String(qRes.cause), /cancel-in-queue/);
  held.resolve();
  assert.equal((await holder).outcome, "committed");
}

void test("AbortSignal cancels active query at full pool, before commit, and in queue", async () => {
  const [appName, tbl] = [`madarch_a6_abort_${String(Date.now())}`, `a6_abort_${String(Date.now())}`];
  await withStorage(appName, 1, async (svc) => {
    const mk = await svc.transaction(NO_ABORT(), (tx) => tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`));
    assert.equal(mk.outcome, "committed");
    const active = new AbortController();
    const activeTx = svc.transaction(active.signal, async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [30]);
      await tx.query("SELECT pg_sleep(10)");
    });
    await waitForActiveQuery(appName);
    const t0 = Date.now();
    active.abort(new Error("cancel-active-full-pool"));
    const aRes = await activeTx;
    assert.equal(aRes.outcome, "rolled_back");
    assert.match(String(aRes.cause), /cancel-active-full-pool/);
    assert.ok(Date.now() - t0 < 3000, "active query cancel exceeded bounded time");
    const preCommit = new AbortController();
    const pRes = await svc.transaction(preCommit.signal, async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [10]);
      preCommit.abort(new Error("cancel-before-commit"));
    });
    assert.equal(pRes.outcome, "rolled_back");
    assert.match(String(pRes.cause), /cancel-before-commit/);
    await runQueueAbort(svc, tbl);
    const nextRows = await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [31]);
      const res = await tx.query(`SELECT id FROM ${tbl} ORDER BY id`);
      await tx.query(`DROP TABLE ${tbl}`);
      return res.rows;
    });
    assert.equal(nextRows.outcome, "committed");
    assert.deepEqual(nextRows.value, [{ id: 31 }]);
  });
  assert.equal(await countConnections(appName), 0);
});

void test("startup probe failure after connect closes pool with 0 PG connections left", async () => {
  const appName = `madarch_a6_fail_${String(Date.now())}`;
  const proxy = await startProbeFailProxy();
  try {
    const kernel = createKernel({
      plugins: [createPostgres({ connectionString: proxy.url, max: 1, applicationName: appName })],
      grants: PG_GRANTS,
    });
    await assert.rejects(kernel.start(), /startup-probe-fail/);
    await assert.rejects(
      kernel.use(storage, () => Promise.resolve("no")),
      /Kernel is not ready/,
    );
    assert.equal(await countConnections(appName), 0);
    await kernel.stop();
  } finally {
    await proxy.close();
  }
});

void test("migrate applies once atomically with narrow tx wrapper and rejects checksum mismatch", async () => {
  const [migId, tbl] = [`a6_mig_${String(Date.now())}`, `a6_mig_tbl_${String(Date.now())}`];
  await withStorage("madarch_a6_mig", 1, async (svc) => {
    let runs = 0;
    await svc.migrate(migId, "sha256:v1", async (tx) => {
      assertNarrowTx(tx);
      runs++;
      await tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`);
    });
    await svc.migrate(migId, "sha256:v1", () => Promise.resolve(void runs++));
    assert.equal(runs, 1);
    await assert.rejects(
      svc.migrate(migId, "sha256:tampered", () => Promise.resolve()),
      (error: unknown) => {
        assert.ok(error instanceof MigrationChecksumMismatchError);
        assert.equal(error.code, "MIGRATION_CHECKSUM_MISMATCH");
        assert.equal(error.migrationId, migId);
        return true;
      },
    );
    await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`DROP TABLE ${tbl}`);
      await tx.query("DELETE FROM madarch_migrations WHERE id = $1", [migId]);
    });
  });
});

// The cold Bun process loads the full CLI composition, including renderer modules.
void test("app entrypoint starts ready with MADARCH_PG_URL and closes cleanly", { timeout: 20000 }, () => {
  const out = execFileSync(process.execPath, ["apps/madarch/src/main.ts", "status"], {
    timeout: 15000,
    env: { ...process.env, MADARCH_PG_URL: PG_URL },
    encoding: "utf8",
  });
  const health = JSON.parse(out.trim()) as { live: boolean; ready: boolean };
  assert.equal(health.live, true);
  assert.equal(health.ready, true);
});
