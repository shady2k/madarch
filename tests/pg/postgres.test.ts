import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import type { Storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/postgres/src/index.ts";

function requirePgUrl(): string {
  const url = process.env.MADARCH_TEST_PG_URL;
  if (!url) throw new Error("MADARCH_TEST_PG_URL is required for PostgreSQL tests");
  return url;
}
const PG_URL = requirePgUrl();

interface ExecResult {
  rows: Array<Record<string, unknown>>;
}
interface DrizzleTx {
  execute(query: string): Promise<ExecResult>;
}

function asTx(value: unknown): DrizzleTx {
  assert.ok(typeof value === "object" && value !== null && "execute" in value);
  assert.equal(typeof (value as { execute: unknown }).execute, "function");
  return value as DrizzleTx;
}

function ctorName(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const proto: unknown = Object.getPrototypeOf(value);
  if (typeof proto !== "object" || proto === null || !("constructor" in proto)) return "";
  const ctor = (proto as { constructor: unknown }).constructor;
  return typeof ctor === "function" ? ctor.name : "";
}

function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function withStorage<T>(appName: string, max: number, fn: (svc: Storage) => Promise<T>): Promise<T> {
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max, applicationName: appName })],
  });
  await kernel.start();
  try {
    return await kernel.use(storage, fn);
  } finally {
    await kernel.stop();
  }
}

async function countConnections(appName: string): Promise<number> {
  return withStorage("madarch_a6_check", 1, (svc) =>
    svc.transaction(new AbortController().signal, async (raw) => {
      const res = await asTx(raw).execute(
        `SELECT count(*)::int AS cnt FROM pg_stat_activity WHERE application_name = '${appName}'`,
      );
      const cnt = res.rows[0]?.cnt;
      return typeof cnt === "number" ? cnt : -1;
    }),
  );
}

void test("postgres opens pool, commits READ COMMITTED tx, rolls back error, and closes cleanly", async () => {
  const appName = `madarch_a6_basic_${String(Date.now())}`;
  const tbl = `a6_basic_${String(Date.now())}`;
  await withStorage(appName, 2, async (svc) => {
    const iso = await svc.transaction(new AbortController().signal, async (raw) => {
      const tx = asTx(raw);
      assert.equal(ctorName(raw), "NodePgTransaction");
      await tx.execute(`CREATE TABLE ${tbl} (id INT PRIMARY KEY, val TEXT NOT NULL)`);
      await tx.execute(`INSERT INTO ${tbl} (id, val) VALUES (1, 'committed')`);
      const res = await tx.execute("SHOW transaction_isolation");
      const val = res.rows[0]?.transaction_isolation;
      return typeof val === "string" ? val : "";
    });
    assert.equal(iso, "read committed");
    await assert.rejects(
      svc.transaction(new AbortController().signal, async (raw) => {
        await asTx(raw).execute(`INSERT INTO ${tbl} (id, val) VALUES (2, 'rolled-back')`);
        throw new Error("boom");
      }),
      /boom/,
    );
    const rows = await svc.transaction(new AbortController().signal, async (raw) => {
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
  const held = gate();
  const entered = gate();
  const holder = svc.transaction(new AbortController().signal, async (raw) => {
    await asTx(raw).execute("SELECT 1");
    entered.resolve();
    await held.promise;
  });
  await entered.promise;
  const queuedTx = svc.transaction(queued.signal, async (raw) => {
    await asTx(raw).execute(`INSERT INTO ${tbl} (id) VALUES (20)`);
  });
  queued.abort(new Error("cancel-in-queue"));
  await assert.rejects(queuedTx, /cancel-in-queue/);
  held.resolve();
  await holder;
}

void test("AbortSignal cancels before commit and in pool queue without stopping postgres plugin", async () => {
  const tbl = `a6_abort_${String(Date.now())}`;
  await withStorage("madarch_a6_abort", 1, async (svc) => {
    await svc.transaction(new AbortController().signal, async (raw) => {
      await asTx(raw).execute(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`);
    });
    const preCommit = new AbortController();
    await assert.rejects(
      svc.transaction(preCommit.signal, async (raw) => {
        await asTx(raw).execute(`INSERT INTO ${tbl} (id) VALUES (10)`);
        preCommit.abort(new Error("cancel-before-commit"));
      }),
      /cancel-before-commit/,
    );
    await runQueueAbort(svc, tbl);
    const count = await svc.transaction(new AbortController().signal, async (raw) => {
      const tx = asTx(raw);
      const res = await tx.execute(`SELECT count(*)::int AS cnt FROM ${tbl}`);
      await tx.execute(`DROP TABLE ${tbl}`);
      const cnt = res.rows[0]?.cnt;
      return typeof cnt === "number" ? cnt : -1;
    });
    assert.equal(count, 0);
  });
});

void test("migrate applies once atomically, allows identical repeat, rejects checksum mismatch", async () => {
  const migId = `a6_mig_${String(Date.now())}`;
  const tbl = `a6_mig_tbl_${String(Date.now())}`;
  await withStorage("madarch_a6_mig", 1, async (svc) => {
    let runs = 0;
    await svc.migrate(migId, "sha256:v1", async (raw) => {
      runs++;
      await asTx(raw).execute(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`);
    });
    await svc.migrate(migId, "sha256:v1", () => {
      runs++;
      return Promise.resolve();
    });
    assert.equal(runs, 1);
    await assert.rejects(
      svc.migrate(migId, "sha256:tampered", () => Promise.resolve()),
      /Migration checksum mismatch/,
    );
    await svc.transaction(new AbortController().signal, async (raw) => {
      const tx = asTx(raw);
      await tx.execute(`DROP TABLE ${tbl}`);
      await tx.execute(`DELETE FROM madarch_migrations WHERE id = '${migId}'`);
    });
  });
});

void test("app entrypoint starts ready with MADARCH_PG_URL and closes cleanly", async () => {
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync(process.execPath, ["apps/madarch/src/main.ts"], {
    env: { ...process.env, MADARCH_PG_URL: PG_URL },
    encoding: "utf8",
  });
  assert.match(out, /live:\s*true/);
  assert.match(out, /ready:\s*true/);
});
