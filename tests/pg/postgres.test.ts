import { execFileSync } from "node:child_process";
import net from "node:net";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import type { Storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/postgres/src/index.ts";

const PG_URL = process.env.MADARCH_TEST_PG_URL ?? "";
if (!PG_URL) throw new Error("MADARCH_TEST_PG_URL is required for PostgreSQL tests");

interface DrizzleTx {
  execute(query: string): Promise<{ rows: Array<Record<string, unknown>> }>;
}
const PG_GRANTS = { postgres: { read: [], provide: [storage.name] } } as const;
const NO_ABORT = () => new AbortController().signal;

function asTx(value: unknown): DrizzleTx {
  assert.ok(typeof value === "object" && value !== null && "execute" in value);
  assert.equal(typeof (value as { execute: unknown }).execute, "function");
  return value as DrizzleTx;
}

function ctorName(value: unknown): string {
  const proto: unknown = typeof value === "object" && value !== null ? Object.getPrototypeOf(value) : null;
  const ctor: unknown =
    typeof proto === "object" && proto !== null && "constructor" in proto ? proto.constructor : null;
  return typeof ctor === "function" ? ctor.name : "";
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

const queryCount = (sql: string): Promise<number> =>
  withStorage("madarch_a6_obs", 1, (svc) =>
    svc.transaction(NO_ABORT(), async (raw) => {
      const cnt = (await asTx(raw).execute(sql)).rows[0]?.cnt;
      return typeof cnt === "number" ? cnt : -1;
    }),
  );

const countConnections = (appName: string): Promise<number> =>
  queryCount(`SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE application_name = '${appName}'`);

async function waitForActiveQuery(appName: string): Promise<void> {
  const deadline = Date.now() + 5000;
  const sql = `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE application_name = '${appName}' AND state = 'active' AND query LIKE '%pg_sleep%'`;
  while (Date.now() < deadline) {
    if ((await queryCount(sql)) >= 1) return;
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
    close: () =>
      new Promise<void>((res) => {
        for (const s of sockets) s.destroy();
        server.close(() => {
          res();
        });
      }),
  };
}

void test("postgres opens pool, commits READ COMMITTED tx, rolls back error, and closes cleanly", async () => {
  const [appName, tbl] = [`madarch_a6_basic_${String(Date.now())}`, `a6_basic_${String(Date.now())}`];
  await withStorage(appName, 2, async (svc) => {
    const iso = await svc.transaction(NO_ABORT(), async (raw) => {
      const tx = asTx(raw);
      assert.equal(ctorName(raw), "NodePgTransaction");
      await tx.execute(`CREATE TABLE ${tbl} (id INT PRIMARY KEY, val TEXT NOT NULL)`);
      await tx.execute(`INSERT INTO ${tbl} (id, val) VALUES (1, 'committed')`);
      const val = (await tx.execute("SHOW transaction_isolation")).rows[0]?.transaction_isolation;
      return typeof val === "string" ? val : "";
    });
    assert.equal(iso, "read committed");
    await assert.rejects(
      svc.transaction(NO_ABORT(), async (raw) => {
        await asTx(raw).execute(`INSERT INTO ${tbl} (id, val) VALUES (2, 'rolled-back')`);
        throw new Error("boom");
      }),
      /boom/,
    );
    const rows = await svc.transaction(NO_ABORT(), async (raw) => {
      const tx = asTx(raw);
      const res = await tx.execute(`SELECT id, val FROM ${tbl} ORDER BY id`);
      await tx.execute(`DROP TABLE ${tbl}`);
      return res.rows;
    });
    assert.deepEqual(rows, [{ id: 1, val: "committed" }]);
  });
  assert.equal(await countConnections(appName), 0);
});

async function runQueueAbort(svc: Storage, tbl: string): Promise<void> {
  const queued = new AbortController();
  const [held, entered] = [gate(), gate()];
  const holder = svc.transaction(NO_ABORT(), async (raw) => {
    await asTx(raw).execute("SELECT 1");
    entered.resolve();
    await held.promise;
  });
  await entered.promise;
  const queuedTx = svc.transaction(queued.signal, (raw) => asTx(raw).execute(`INSERT INTO ${tbl} (id) VALUES (20)`));
  queued.abort(new Error("cancel-in-queue"));
  await assert.rejects(queuedTx, /cancel-in-queue/);
  held.resolve();
  await holder;
}

void test("AbortSignal cancels active query at full pool, before commit, and in queue", async () => {
  const [appName, tbl] = [`madarch_a6_abort_${String(Date.now())}`, `a6_abort_${String(Date.now())}`];
  await withStorage(appName, 1, async (svc) => {
    await svc.transaction(NO_ABORT(), (r) => asTx(r).execute(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`));
    const active = new AbortController();
    const activeTx = svc.transaction(active.signal, async (raw) => {
      await asTx(raw).execute(`INSERT INTO ${tbl} (id) VALUES (30)`);
      await asTx(raw).execute("SELECT pg_sleep(10)");
    });
    await waitForActiveQuery(appName);
    const t0 = Date.now();
    active.abort(new Error("cancel-active-full-pool"));
    await assert.rejects(activeTx, /cancel-active-full-pool/);
    assert.ok(Date.now() - t0 < 3000, "active query cancel exceeded bounded time");
    const preCommit = new AbortController();
    await assert.rejects(
      svc.transaction(preCommit.signal, async (raw) => {
        await asTx(raw).execute(`INSERT INTO ${tbl} (id) VALUES (10)`);
        preCommit.abort(new Error("cancel-before-commit"));
      }),
      /cancel-before-commit/,
    );
    await runQueueAbort(svc, tbl);
    const nextRows = await svc.transaction(NO_ABORT(), async (raw) => {
      const tx = asTx(raw);
      await tx.execute(`INSERT INTO ${tbl} (id) VALUES (31)`);
      const res = await tx.execute(`SELECT id FROM ${tbl} ORDER BY id`);
      await tx.execute(`DROP TABLE ${tbl}`);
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

void test("migrate applies once atomically, allows identical repeat, rejects checksum mismatch", async () => {
  const [migId, tbl] = [`a6_mig_${String(Date.now())}`, `a6_mig_tbl_${String(Date.now())}`];
  await withStorage("madarch_a6_mig", 1, async (svc) => {
    let runs = 0;
    await svc.migrate(migId, "sha256:v1", async (raw) => {
      runs++;
      await asTx(raw).execute(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`);
    });
    await svc.migrate(migId, "sha256:v1", () => Promise.resolve(void runs++));
    assert.equal(runs, 1);
    await assert.rejects(
      svc.migrate(migId, "sha256:tampered", () => Promise.resolve()),
      /Migration checksum mismatch/,
    );
    await svc.transaction(NO_ABORT(), async (raw) => {
      await asTx(raw).execute(`DROP TABLE ${tbl}`);
      await asTx(raw).execute(`DELETE FROM madarch_migrations WHERE id = '${migId}'`);
    });
  });
});

void test("app entrypoint starts ready with MADARCH_PG_URL and closes cleanly", () => {
  const out = execFileSync(process.execPath, ["apps/madarch/src/main.ts"], {
    env: { ...process.env, MADARCH_PG_URL: PG_URL },
    encoding: "utf8",
  });
  assert.match(out, /live:\s*true/);
  assert.match(out, /ready:\s*true/);
});
