import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_ABORT, startCommitProxy, withStorage } from "./pg-helpers.ts";

void test("late abort after COMMIT sent still returns committed", async () => {
  const tbl = `pg_late_${String(Date.now())}`;
  await withStorage("madarch_late_setup", 1, (svc) =>
    svc.transaction(NO_ABORT(), (tx) => tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`)),
  );
  const ctrl = new AbortController();
  const proxy = await startCommitProxy(
    "delay",
    () => {
      ctrl.abort(new Error("late-abort"));
    },
    false,
  );
  try {
    await withStorage(
      "madarch_late_abort",
      1,
      async (svc) => {
        proxy.arm();
        const res = await svc.transaction(ctrl.signal, async (tx) => {
          await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [7]);
          return "ok";
        });
        assert.equal(res.outcome, "committed");
        assert.equal(res.value, "ok");
      },
      proxy.url,
    );
  } finally {
    await proxy.close();
    await withStorage("madarch_late_clean", 1, (svc) =>
      svc.transaction(NO_ABORT(), (tx) => tx.query(`DROP TABLE IF EXISTS ${tbl}`)),
    );
  }
});

void test("real PG COMMIT refusal (deferred constraint and aborted tx) returns rolled_back", async () => {
  const tbl = `pg_def_${String(Date.now())}`;
  await withStorage("madarch_def_commit", 1, async (svc) => {
    await svc.transaction(NO_ABORT(), (tx) =>
      tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY, ref INT REFERENCES ${tbl}(id) DEFERRABLE INITIALLY DEFERRED)`),
    );
    const deferred = await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id, ref) VALUES (1, 999)`);
    });
    assert.equal(deferred.outcome, "rolled_back");
    const caughtErr = await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`INSERT INTO ${tbl} (id, ref) VALUES (2, 2)`);
      await tx.query("SELECT 1/0").catch(() => undefined);
    });
    assert.equal(caughtErr.outcome, "rolled_back");
    const verify = await svc.transaction(NO_ABORT(), async (tx) => {
      const res = await tx.query(`SELECT id FROM ${tbl}`);
      await tx.query(`DROP TABLE ${tbl}`);
      return res.rows;
    });
    assert.equal(verify.outcome, "committed");
    assert.deepEqual(verify.value, []);
  });
});

void test("lost confirmation after COMMIT returns unknown, destroys bad conn, and keeps write", async () => {
  const tbl = `pg_unk_${String(Date.now())}`;
  await withStorage("madarch_unk_setup", 1, (svc) =>
    svc.transaction(NO_ABORT(), (tx) => tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`)),
  );
  const proxy = await startCommitProxy("drop", undefined, false);
  try {
    await withStorage(
      "madarch_unk_drop",
      1,
      async (svc) => {
        proxy.arm();
        const res = await svc.transaction(NO_ABORT(), async (tx) => {
          await tx.query(`INSERT INTO ${tbl} (id) VALUES ($1)`, [42]);
        });
        assert.equal(res.outcome, "unknown");
        const next = await svc.transaction(NO_ABORT(), async (tx) => {
          return (await tx.query(`SELECT id FROM ${tbl}`)).rows;
        });
        assert.equal(next.outcome, "committed");
        assert.deepEqual(next.value, [{ id: 42 }]);
      },
      proxy.url,
    );
  } finally {
    await proxy.close();
    await withStorage("madarch_unk_clean", 1, (svc) =>
      svc.transaction(NO_ABORT(), (tx) => tx.query(`DROP TABLE IF EXISTS ${tbl}`)),
    );
  }
});

void test("concurrent migrations serialize cleanly and execute DDL once", async () => {
  const [migId, tbl] = [`pg_race_mig_${String(Date.now())}`, `pg_race_tbl_${String(Date.now())}`];
  await withStorage("madarch_mig_race", 2, async (svc) => {
    let runs = 0;
    const work = async (tx: Parameters<Parameters<typeof svc.migrate>[2]>[0]) => {
      runs++;
      await tx.query(`CREATE TABLE ${tbl} (id INT PRIMARY KEY)`);
    };
    await Promise.all([svc.migrate(migId, "sha256:race1", work), svc.migrate(migId, "sha256:race1", work)]);
    assert.equal(runs, 1);
    await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(`DROP TABLE ${tbl}`);
      await tx.query("DELETE FROM madarch_migrations WHERE id = $1", [migId]);
    });
  });
});
