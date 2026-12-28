import { expect, test } from "bun:test";
import {
  importWorkspaceSettings,
  migrateWorkspaceSettings,
  readWorkspaceSettings,
  updateWorkspaceSettings,
} from "../../plugins/storage/workspace/src/postgres-settings.ts";
import { NO_ABORT, withStorage } from "./pg-helpers.ts";

test("workspace settings import preserves explicit empty languages and does not overwrite later edits", async () => {
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString();
  const record = { id, name: "Fixture", plugins: [], translationLanguages: [], createdAt: stamp, updatedAt: stamp };
  await withStorage("workspace_settings_test", 2, async (storage) => {
    await migrateWorkspaceSettings(storage);
    const imported = await storage.transaction(NO_ABORT(), async (tx) => {
      await importWorkspaceSettings(tx, [record]);
      return (await readWorkspaceSettings(tx, id, "share")).translationLanguages;
    });
    expect(imported).toEqual({ outcome: "committed", value: [] });
    const updated = await storage.transaction(NO_ABORT(), async (tx) => {
      await updateWorkspaceSettings(tx, id, (current) => ({ ...current, translationLanguages: ["ru"] }));
    });
    expect(updated.outcome).toBe("committed");
    const repeated = await storage.transaction(NO_ABORT(), async (tx) => {
      await importWorkspaceSettings(tx, [record]);
      return (await readWorkspaceSettings(tx, id, "share")).translationLanguages;
    });
    expect(repeated).toEqual({ outcome: "committed", value: ["ru"] });
  });
});
