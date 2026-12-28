import { expect, test } from "bun:test";
import {
  createWorkspaceSettings,
  migrateWorkspaceSettings,
  readWorkspaceSettings,
  updateWorkspaceSettings,
} from "../../plugins/storage/workspace/src/postgres-settings.ts";
import { NO_ABORT, withStorage } from "./pg-helpers.ts";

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
