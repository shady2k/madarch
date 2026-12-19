import { execFileSync } from "node:child_process";
import net from "node:net";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import type { Storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";

const PG_URL = process.env.MADARCH_TEST_PG_URL ?? "";
if (!PG_URL) throw new Error("MADARCH_TEST_PG_URL is required for PostgreSQL tests");

type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];
const PG_GRANTS = { postgres: { read: [], provide: [storage.name] } } as const;
const NO_ABORT = () => new AbortController().signal;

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

function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  return { promise: new Promise<void>((res) => (resolve = res)), resolve };
}

async function withStorage<T>(appName: string, max: number, fn: (svc: Storage) => Promise<T>): Promise<T> {
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max, applicationName: appName })],
    grants: PG_GRANTS,
  });
  await kernel.start();
  try {
    return await kernel.use(storage, fn);
  } finally {
    await kernel.stop();
  }
}

const queryCount = (sql: string, params?: readonly unknown[]): Promise<number> =>
  withStorage("madarch_a6_obs", 1, (svc) =>
    svc.transaction(NO_ABORT(), async (tx) => {
      const cnt = (await tx.query(sql, params)).rows[0]?.cnt;
      return typeof cnt === "number" ? cnt : -1;
    }),
  );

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
  const close = (): Promise<void> =>
    new Promise<void>((res) => {
      for (const s of sockets) s.destroy();
      server.close(() => {
        res();
      });
    });
  return { url: target.toString(), close };
}

void test("postgres commits READ COMMITTED tx with narrow tx wrapper, rolls back error, closes cleanly", async () => {
  const [appName, tbl] = [`madarch_a6_basic_${String(Date.now())}`, `a6_basic_${String(Date.now())}`];
  await withStorage(appName, 2, async (svc) => {
    let leakedTx: StorageTx | undefined;
    const iso = await svc.transaction(NO_ABORT(), async (tx) => {
      assertNarrowTx(tx);
      leakedTx = tx;
      await tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY, val TEXT NOT NULL)`);
      await tx.query(`INSERT INTO ${tbl} (id, val) VALUES ($1, $2)`, [1, "committed"]);
      const val = (await tx.query("SHOW transaction_isolation")).rows[0]?.transaction_isolation;
      return typeof val === "string" ? val : "";
    });
    assert.equal(iso, "read committed");
    assert.ok(leakedTx);
    await assert.rejects(leakedTx.query("SELECT 1"), /Transaction is closed/);
    await assert.rejects(
      svc.transaction(NO_ABORT(), async (tx) => {
        await tx.query(`INSERT INTO ${tbl} (id, val) VALUES ($1, $2)`, [2, "rolled-back"]);
        throw new Error("boom");
      }),
      /boom/,
    );
    const rows = await svc.transaction(NO_ABORT(), async (tx) => {
      const res = await tx.query(`SELECT id, val FROM ${tbl} ORDER BY id`);
      await tx.query(`DROP TABLE ${tbl}`);
      return res.rows;
    });
    assert.deepEqual(rows, [{ id: 1, val: "committed" }]);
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
  await assert.rejects(queuedTx, /cancel-in-queue/);
  held.resolve();
  await holder;
}

void test("AbortSignal cancels active query at full pool, before commit, and in queue", async () => {
  const [appName, tbl] = [`madarch_a6_abort_${String(Date.now())}`, `a6_abort_${String(Date.now())}`];
  await withStorage(appName, 1, async (svc) => {
    await svc.transaction(NO_ABORT(), (tx) => tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`));
    const active = new AbortController();
    const activeTx = svc.transaction(active.signal, async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [30]);
      await tx.query("SELECT pg_sleep(10)");
    });
    await waitForActiveQuery(appName);
    const t0 = Date.now();
    active.abort(new Error("cancel-active-full-pool"));
    await assert.rejects(activeTx, /cancel-active-full-pool/);
    assert.ok(Date.now() - t0 < 3000, "active query cancel exceeded bounded time");
    const preCommit = new AbortController();
    await assert.rejects(
      svc.transaction(preCommit.signal, async (tx) => {
        await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [10]);
        preCommit.abort(new Error("cancel-before-commit"));
      }),
      /cancel-before-commit/,
    );
    await runQueueAbort(svc, tbl);
    const nextRows = await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [31]);
      const res = await tx.query(`SELECT id FROM ${tbl} ORDER BY id`);
      await tx.query(`DROP TABLE ${tbl}`);
      return res.rows;
    });
    assert.deepEqual(nextRows, [{ id: 31 }]);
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
      /Migration checksum mismatch/,
    );
    await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`DROP TABLE ${tbl}`);
      await tx.query("DELETE FROM madarch_migrations WHERE id = $1", [migId]);
    });
  });
});

void test("app entrypoint starts ready with MADARCH_PG_URL and closes cleanly", () => {
  const out = execFileSync(process.execPath, ["apps/madarch/src/main.ts", "status"], {
    env: { ...process.env, MADARCH_PG_URL: PG_URL },
    encoding: "utf8",
  });
  assert.match(out, /live:\s*true/);
  assert.match(out, /ready:\s*true/);
});
