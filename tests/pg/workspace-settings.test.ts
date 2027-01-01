import { expect, test } from "bun:test";
import { storage as storageToken, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { workspaceState } from "../../packages/contracts/workspace-state/src/index.ts";
import type { Plugin, PluginContext } from "../../packages/plugin-api/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import {
  createPostgresWorkspaceStorage,
  createWorkspaceSettings,
  migrateWorkspaceSettings,
  readWorkspaceSettings,
  updateWorkspaceSettings,
} from "../../plugins/storage/workspace/src/index.ts";
import { NO_ABORT, withStorage } from "./pg-helpers.ts";

async function bootPgWorkspace(svc: Storage) {
  const ws = createPostgresWorkspaceStorage();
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
  return { kernel, store: ws.storage };
}

test("workspace settings start empty and reject duplicate creation without overwriting edits", async () => {
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString();
  const record = { id, name: "Fixture", plugins: [], translationLanguages: [], createdAt: stamp, updatedAt: stamp };
  await withStorage("workspace_settings_test", 2, async (storage) => {
    await migrateWorkspaceSettings(storage);
    const created = await storage.transaction(NO_ABORT(), async (tx) => {
      await createWorkspaceSettings(tx, record);
      return (await readWorkspaceSettings(tx, id, "share")).translationLanguages;
    });
    expect(created).toEqual({ outcome: "committed", value: [] });
    const updated = await storage.transaction(NO_ABORT(), async (tx) => {
      await updateWorkspaceSettings(tx, id, (current) => ({ ...current, translationLanguages: ["ru"] }));
    });
    expect(updated.outcome).toBe("committed");
    const duplicate = await storage.transaction(NO_ABORT(), (tx) => createWorkspaceSettings(tx, record));
    expect(duplicate.outcome).toBe("rolled_back");
    const saved = await storage.transaction(NO_ABORT(), async (tx) => {
      return (await readWorkspaceSettings(tx, id, "share")).translationLanguages;
    });
    expect(saved).toEqual({ outcome: "committed", value: ["ru"] });
  });
});

test("FOR SHARE read waits for FOR UPDATE settings change and sees committed value", async () => {
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString();
  const record = { id, name: "Race", plugins: [], translationLanguages: [], createdAt: stamp, updatedAt: stamp };
  await withStorage("workspace_settings_race", 3, async (storage) => {
    await migrateWorkspaceSettings(storage);
    await storage.transaction(NO_ABORT(), (tx) => createWorkspaceSettings(tx, record));

    let lockedResolve: () => void = () => undefined;
    const locked = new Promise<void>((r) => {
      lockedResolve = r;
    });
    let releaseResolve: () => void = () => undefined;
    const release = new Promise<void>((r) => {
      releaseResolve = r;
    });

    const writer = storage.transaction(NO_ABORT(), async (tx) => {
      await updateWorkspaceSettings(tx, id, (cur) => ({ ...cur, translationLanguages: ["ru"] }));
      lockedResolve();
      await release;
    });

    await locked;
    let readerFinished = false;
    const reader = storage.transaction(NO_ABORT(), async (tx) => {
      const seen = await readWorkspaceSettings(tx, id, "share");
      readerFinished = true;
      return seen.translationLanguages;
    });

    await Bun.sleep(50);
    expect(readerFinished).toBe(false);
    releaseResolve();

    const [writerRes, readerRes] = await Promise.all([writer, reader]);
    expect(writerRes.outcome).toBe("committed");
    expect(readerRes).toEqual({ outcome: "committed", value: ["ru"] });
  });
});

async function seedAndRollbackWorkspace(svc: Storage, id: string, stamp: string): Promise<void> {
  const first = await bootPgWorkspace(svc);
  try {
    await first.store.transactAsync?.("ignored.json", (state) => {
      state.workspaces.push({
        id,
        name: "PG Space",
        plugins: ["translation"],
        translationLanguages: ["ru"],
        createdAt: stamp,
        updatedAt: stamp,
      });
      state.lastWorkspaceId = id;
      state.sources = { [id]: [{ id: "src-1" }] };
    });
    let caught: Error | undefined;
    try {
      await first.store.transactAsync?.("ignored.json", (state) => {
        const current = state.workspaces[0];
        if (current) state.workspaces[0] = { ...current, translationLanguages: [] };
        throw new Error("boom");
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toBe("boom");
    expect(first.store.read("ignored.json").workspaces[0]?.translationLanguages).toEqual(["ru"]);
  } finally {
    await first.kernel.stop();
  }
}

test("createPostgresWorkspaceStorage persists state and ignores rolled-back edits", async () => {
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString();
  await withStorage("workspace_settings_plugin", 2, async (svc) => {
    await seedAndRollbackWorkspace(svc, id, stamp);
    const second = await bootPgWorkspace(svc);
    try {
      const loaded = second.store.read("ignored.json");
      expect(loaded.lastWorkspaceId).toBe(id);
      expect(loaded.workspaces[0]?.translationLanguages).toEqual(["ru"]);
      expect(loaded.sources?.[id]).toEqual([{ id: "src-1" }]);
    } finally {
      await second.kernel.stop();
    }
  });
});
