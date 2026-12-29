import { expect, test } from "bun:test";
import { storage as storageToken, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { workspaceState } from "../../packages/contracts/workspace-state/src/index.ts";
import type { Plugin, PluginContext } from "../../packages/plugin-api/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createWorkspaceStore, type WorkspaceStore } from "../../plugins/platform/workspace/src/store.ts";
import { writeOps } from "../../plugins/platform/workspace/src/operations.ts";
import { createPostgresWorkspaceStorage } from "../../plugins/storage/workspace/src/index.ts";
import { purgeWorkspaceRowsInTx, type WorkspaceSqlTx } from "../../apps/madarch/src/workspace-cleanup.ts";
import { NO_ABORT, withStorage } from "./pg-helpers.ts";

const purgeAll = async (tx: WorkspaceSqlTx, removedIds: readonly string[]) => {
  for (const id of removedIds) await purgeWorkspaceRowsInTx(tx, id);
};

async function bootPgWorkspace(
  svc: Storage,
  onBeforeDelete?: (tx: WorkspaceSqlTx, removedIds: readonly string[]) => Promise<void>,
) {
  const ws = createPostgresWorkspaceStorage(onBeforeDelete ? { onBeforeDelete } : undefined);
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "pg-test", requires: [], provides: [storageToken] },
    setup(ctx: PluginContext) {
      ctx.provide(storageToken, svc);
    },
  };
  const kernel = createKernel({
    plugins: [provider, ws.plugin],
    grants: {
      "pg-test": { read: [], provide: [storageToken] },
      "workspace-storage": { read: [storageToken], provide: [workspaceState] },
    },
  });
  await kernel.start();
  return { kernel, storage: ws.storage };
}

function makeDeleteOp(store: WorkspaceStore, events: string[]) {
  const ops = writeOps(
    {
      store,
      available: new Set(),
      onActiveChange: (rec) => {
        events.push(`active:${rec.id}`);
      },
      onActiveClear: () => {
        events.push("clear");
      },
    },
    () => ({ plugins: [] }) as never,
  );
  const op = ops.find((item) => item.name === "workspace.delete");
  if (!op) throw new Error("workspace.delete op missing");
  return op;
}

async function resetFixtures(svc: Storage) {
  const res = await svc.transaction(NO_ABORT(), async (tx) => {
    await tx.query(
      "CREATE TABLE IF NOT EXISTS madarch_events (id text PRIMARY KEY, workspace_id text NOT NULL, topic text NOT NULL)",
    );
    await tx.query("CREATE TABLE IF NOT EXISTS ai_workspace_policies (workspace_id text PRIMARY KEY)");
    await tx.query("TRUNCATE TABLE madarch_events, ai_workspace_policies");
    const reg = await tx.query("SELECT to_regclass('madarch_workspace_settings') AS oid");
    if (reg.rows[0]?.oid) await tx.query("DELETE FROM madarch_workspace_settings");
  });
  expect(res.outcome).toBe("committed");
}

async function readSnapshot(svc: Storage) {
  const res = await svc.transaction(NO_ABORT(), async (tx) => ({
    settings: (
      await tx.query("SELECT workspace_id, last_opened_at IS NOT NULL AS is_last FROM madarch_workspace_settings")
    ).rows,
    events: (await tx.query("SELECT id, workspace_id FROM madarch_events")).rows,
    policies: (await tx.query("SELECT workspace_id FROM ai_workspace_policies")).rows,
  }));
  if (res.outcome !== "committed") throw new Error("snapshot query failed");
  return res.value;
}

async function seedScoped(svc: Storage, wsA: string, wsB: string) {
  const res = await svc.transaction(NO_ABORT(), async (tx) => {
    await tx.query("INSERT INTO madarch_events (id, workspace_id, topic) VALUES ($1, $2, $5), ($3, $4, $5)", [
      "ev-a",
      wsA,
      "ev-b",
      wsB,
      "test.event",
    ]);
    await tx.query("INSERT INTO ai_workspace_policies (workspace_id) VALUES ($1), ($2)", [wsA, wsB]);
  });
  expect(res.outcome).toBe("committed");
}

const callCtx = (workspaceId: string) =>
  ({ signal: NO_ABORT(), workspaceId, actor: "owner", permissions: new Set(["workspace.write"]) }) as never;

async function verifyActiveDelete(svc: Storage, store: WorkspaceStore, events: string[]) {
  const wsA = await store.createAsync({ name: "Alpha" }, NO_ABORT());
  const wsB = await store.createAsync({ name: "Beta" }, NO_ABORT());
  await store.openAsync(wsA.id, NO_ABORT());
  await seedScoped(svc, wsA.id, wsB.id);
  const res = await makeDeleteOp(store, events).handler({ workspaceId: wsA.id }, callCtx(wsA.id));
  expect((res as { outcome: string }).outcome).toBe("committed");
  expect(events).toEqual([`active:${wsB.id}`]);
  const snap = await readSnapshot(svc);
  expect(snap.settings).toEqual([{ workspace_id: wsB.id, is_last: true }]);
  expect(snap.events).toEqual([{ id: "ev-b", workspace_id: wsB.id }]);
  expect(snap.policies).toEqual([{ workspace_id: wsB.id }]);
  return wsB.id;
}

async function verifyRestartAndLastDelete(svc: Storage, wsBId: string) {
  const events: string[] = [];
  const restarted = await bootPgWorkspace(svc, purgeAll);
  try {
    const store = createWorkspaceStore(restarted.storage, "memory");
    expect(store.list().map((w) => w.id)).toEqual([wsBId]);
    expect(store.lastWorkspaceId()).toBe(wsBId);
    const res = await makeDeleteOp(store, events).handler({ workspaceId: wsBId }, callCtx(wsBId));
    expect((res as { outcome: string }).outcome).toBe("committed");
    expect(events).toEqual(["clear"]);
    expect(store.list()).toEqual([]);
    expect(store.lastWorkspaceId()).toBeNull();
    const snap = await readSnapshot(svc);
    expect(snap).toEqual({ settings: [], events: [], policies: [] });
  } finally {
    await restarted.kernel.stop();
  }
}

test("workspace.delete atomically purges scoped rows, switches active, persists across restart, and clears on last", async () => {
  await withStorage("workspace_delete_pg", 2, async (svc) => {
    await resetFixtures(svc);
    const boot = await bootPgWorkspace(svc, purgeAll);
    const events: string[] = [];
    let wsBId = "";
    try {
      wsBId = await verifyActiveDelete(svc, createWorkspaceStore(boot.storage, "memory"), events);
    } finally {
      await boot.kernel.stop();
    }
    await verifyRestartAndLastDelete(svc, wsBId);
  });
});

async function runRollbackCheck(svc: Storage, store: WorkspaceStore) {
  const ws = await store.createAsync({ name: "KeepMe" }, NO_ABORT());
  const seed = await svc.transaction(NO_ABORT(), async (tx) => {
    await tx.query("INSERT INTO madarch_events (id, workspace_id, topic) VALUES ($1, $2, $3)", [
      "ev-keep",
      ws.id,
      "test.event",
    ]);
  });
  expect(seed.outcome).toBe("committed");
  let caught: unknown;
  try {
    await store.removeAsync(ws.id, NO_ABORT());
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toContain("Simulated cleanup failure");
  expect(store.list().map((w) => w.id)).toEqual([ws.id]);
  const snap = await readSnapshot(svc);
  expect(snap.settings).toEqual([{ workspace_id: ws.id, is_last: true }]);
  expect(snap.events).toEqual([{ id: "ev-keep", workspace_id: ws.id }]);
}

test("workspace.delete rolls back workspace row and scoped deletes if cleanup fails", async () => {
  await withStorage("workspace_delete_rollback_pg", 2, async (svc) => {
    await resetFixtures(svc);
    const boot = await bootPgWorkspace(svc, async (tx, removedIds) => {
      await purgeAll(tx, removedIds);
      throw new Error("Simulated cleanup failure");
    });
    try {
      await runRollbackCheck(svc, createWorkspaceStore(boot.storage, "memory"));
    } finally {
      await boot.kernel.stop();
    }
  });
});
