import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import { operations } from "../../packages/contracts/operations/src/index.ts";
import { storage as storageToken, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { workspaceState } from "../../packages/contracts/workspace-state/src/index.ts";
import type { Plugin, PluginContext } from "../../packages/plugin-api/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { createWorkspaceStore, type WorkspaceStore } from "../../plugins/platform/workspace/src/store.ts";
import { writeOps } from "../../plugins/platform/workspace/src/operations.ts";
import { createPostgresWorkspaceStorage } from "../../plugins/storage/workspace/src/index.ts";
import { compose } from "../../apps/madarch/src/main.ts";
import { restoreWorkspace } from "../../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../../apps/madarch/src/host.ts";
import { purgeWorkspaceRowsInTx, type WorkspaceSqlTx } from "../../apps/madarch/src/workspace-cleanup.ts";
import { NO_ABORT, PG_URL, withStorage } from "./pg-helpers.ts";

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

async function clearRows(svc: Storage) {
  const res = await svc.transaction(NO_ABORT(), async (tx) => {
    for (const tbl of ["madarch_graph_revisions", "ai_workspace_policies", "madarch_workspace_settings"]) {
      const reg = await tx.query("SELECT to_regclass($1) AS oid", [tbl]);
      if (reg.rows[0]?.oid) await tx.query(`DELETE FROM ${tbl}`);
    }
  });
  expect(res.outcome).toBe("committed");
}

async function readSnapshot(svc: Storage) {
  const res = await svc.transaction(NO_ABORT(), async (tx) => ({
    settings: (
      await tx.query("SELECT workspace_id, last_opened_at IS NOT NULL AS is_last FROM madarch_workspace_settings")
    ).rows,
    revisions: (await tx.query("SELECT graph_id, revision FROM madarch_graph_revisions")).rows,
    policies: (await tx.query("SELECT workspace_id FROM ai_workspace_policies")).rows,
  }));
  if (res.outcome !== "committed") throw new Error("snapshot query failed");
  return res.value;
}

async function seedScoped(svc: Storage, wsA: string, wsB: string) {
  const res = await svc.transaction(NO_ABORT(), async (tx) => {
    await tx.query("INSERT INTO madarch_graph_revisions (graph_id, revision) VALUES ($1, 'r1'), ($2, 'r2')", [
      wsA,
      wsB,
    ]);
    await tx.query("INSERT INTO ai_workspace_policies (workspace_id) VALUES ($1), ($2)", [wsA, wsB]);
  });
  expect(res.outcome).toBe("committed");
}

const callCtx = (workspaceId: string) =>
  ({ signal: NO_ABORT(), workspaceId, actor: "owner", permissions: new Set(["workspace.write"]) }) as never;

async function withTempMadarchHome<T>(fn: () => Promise<T>): Promise<T> {
  const prevHome = process.env.MADARCH_HOME;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alx5725-compose-"));
  process.env.MADARCH_HOME = dir;
  try {
    return await fn();
  } finally {
    if (prevHome === undefined) delete process.env.MADARCH_HOME;
    else process.env.MADARCH_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runComposeDeletePhase(svc: Storage): Promise<string> {
  const host = readHost(process.env, true);
  const app = compose(host, PG_URL, false, "postgres");
  await app.kernel.start();
  try {
    expect(app.kernel.health().ready).toBe(true);
    return await app.kernel.use(operations, async (ops) => {
      const a = (await ops.invoke("workspace.create", { name: "Alpha" })) as {
        outcome: string;
        value?: { id?: string };
      };
      const b = (await ops.invoke("workspace.create", { name: "Beta" })) as {
        outcome: string;
        value?: { id?: string };
      };
      expect(a.outcome).toBe("committed");
      expect(b.outcome).toBe("committed");
      const wsA = a.value?.id ?? "";
      const wsB = b.value?.id ?? "";
      expect(wsA).not.toBe("");
      expect(wsB).not.toBe("");
      await ops.invoke("workspace.open", { workspaceId: wsA });
      await seedScoped(svc, wsA, wsB);
      const del = (await ops.invoke("workspace.delete", { workspaceId: wsA })) as { outcome: string };
      expect(del.outcome).toBe("committed");
      expect(host.current().workspaceId).toBe(wsB);
      const snap = await readSnapshot(svc);
      expect(snap.settings).toEqual([{ workspace_id: wsB, is_last: true }]);
      expect(snap.revisions).toEqual([{ graph_id: wsB, revision: "r2" }]);
      expect(snap.policies).toEqual([{ workspace_id: wsB }]);
      return wsB;
    });
  } finally {
    await app.kernel.stop();
  }
}

async function runComposeRestartPhase(svc: Storage, wsB: string): Promise<void> {
  const host = readHost(process.env, true);
  const app = compose(host, PG_URL, false, "postgres");
  await app.kernel.start();
  try {
    restoreWorkspace(host, app.start.workspace);
    expect(host.current().workspaceId).toBe(wsB);
    await app.kernel.use(operations, async (ops) => {
      const before = (await ops.invoke("workspace.list", {})) as {
        activeWorkspaceId: string | null;
        workspaces: { id: string }[];
      };
      expect(before.activeWorkspaceId).toBe(wsB);
      expect(before.workspaces.map((w) => w.id)).toEqual([wsB]);
      const del = (await ops.invoke("workspace.delete", { workspaceId: wsB })) as { outcome: string };
      expect(del.outcome).toBe("committed");
      const after = (await ops.invoke("workspace.list", {})) as {
        activeWorkspaceId: string | null;
        workspaces: { id: string }[];
      };
      expect(after.activeWorkspaceId).toBeNull();
      expect(after.workspaces).toEqual([]);
    });
    expect(host.current().workspaceId).toBe("");
    expect(await readSnapshot(svc)).toEqual({ settings: [], revisions: [], policies: [] });
  } finally {
    await app.kernel.stop();
  }
}

test("composed app workspace.delete purges scoped PG rows via real wiring and persists across restart", async () => {
  await withStorage("workspace_delete_compose_pg", 2, async (svc) => {
    await clearRows(svc);
    await withTempMadarchHome(async () => {
      const wsB = await runComposeDeletePhase(svc);
      await runComposeRestartPhase(svc, wsB);
    });
  });
});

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
  expect(snap.revisions).toEqual([{ graph_id: wsB.id, revision: "r2" }]);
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
    expect(await readSnapshot(svc)).toEqual({ settings: [], revisions: [], policies: [] });
  } finally {
    await restarted.kernel.stop();
  }
}

test("workspace.delete atomically purges scoped rows, switches active, persists across restart, and clears on last", async () => {
  await withStorage("workspace_delete_pg", 2, async (svc) => {
    await clearRows(svc);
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
    await tx.query("INSERT INTO madarch_graph_revisions (graph_id, revision) VALUES ($1, 'r-keep')", [ws.id]);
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
  expect(snap.revisions).toEqual([{ graph_id: ws.id, revision: "r-keep" }]);
}

test("workspace.delete rolls back workspace row and scoped deletes if cleanup fails", async () => {
  await withStorage("workspace_delete_rollback_pg", 2, async (svc) => {
    await clearRows(svc);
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
