import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { NO_ABORT, PG_GRANTS, PG_URL } from "./pg-helpers.ts";

void describe("isolated postgres plugin boot", () => {
  void it("starts cleanly with grants against disposable PostgreSQL and stops cleanly", async () => {
    const plugin = createPostgres({ connectionString: PG_URL, max: 1, applicationName: "madarch_iso_boot" });
    const kernel = createKernel({ plugins: [plugin], grants: PG_GRANTS });
    try {
      await kernel.start();
      assert.equal(kernel.health().ready, true);
      await kernel.use(storage, async (svc) => {
        const res = await svc.transaction(NO_ABORT(), async (tx) => (await tx.query("SELECT 1 AS ok")).rows[0]?.ok);
        assert.equal(res.outcome, "committed");
        assert.equal(res.value, 1);
      });
    } finally {
      await kernel.stop();
    }
    assert.equal(kernel.health().ready, false);
  });

  void it("fails closed without host grants before opening a connection", async () => {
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
  });
});
