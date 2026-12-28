import type { Storage, StorageTransaction } from "@madarch/contract-storage";
import type { RawWorkspaceRecord } from "@madarch/contract-workspace-state";

export async function migrateWorkspaceSettings(storage: Storage): Promise<void> {
  await storage.migrate("workspace_settings_v1", "workspace-settings-jsonb-v1", async (tx) => {
    await tx.query(`CREATE TABLE IF NOT EXISTS madarch_workspace_settings (
      workspace_id text PRIMARY KEY,
      record jsonb NOT NULL,
      sources jsonb,
      last_opened_at timestamptz
    )`);
  });
}

export async function createWorkspaceSettings(tx: StorageTransaction, record: RawWorkspaceRecord): Promise<void> {
  await tx.query("INSERT INTO madarch_workspace_settings (workspace_id, record) VALUES ($1, $2::jsonb)", [
    record.id,
    JSON.stringify(record),
  ]);
}

export async function readOptionalWorkspaceSettings(
  tx: StorageTransaction,
  workspaceId: string,
  mode: "share" | "update",
): Promise<RawWorkspaceRecord | undefined> {
  const lock = mode === "share" ? "FOR SHARE" : "FOR UPDATE";
  const { rows } = await tx.query(`SELECT record FROM madarch_workspace_settings WHERE workspace_id = $1 ${lock}`, [
    workspaceId,
  ]);
  const record = rows[0]?.record as RawWorkspaceRecord | undefined;
  return record && record.id === workspaceId ? record : undefined;
}

export async function readWorkspaceSettings(
  tx: StorageTransaction,
  workspaceId: string,
  mode: "share" | "update",
): Promise<RawWorkspaceRecord> {
  const record = await readOptionalWorkspaceSettings(tx, workspaceId, mode);
  if (!record) throw new Error("Workspace settings unavailable");
  return record;
}

export async function updateWorkspaceSettings(
  tx: StorageTransaction,
  workspaceId: string,
  change: (current: RawWorkspaceRecord) => RawWorkspaceRecord,
): Promise<RawWorkspaceRecord> {
  const next = change(await readWorkspaceSettings(tx, workspaceId, "update"));
  if (next.id !== workspaceId) throw new Error("Workspace settings cannot change workspace identity");
  await tx.query("UPDATE madarch_workspace_settings SET record = $2::jsonb WHERE workspace_id = $1", [
    workspaceId,
    JSON.stringify(next),
  ]);
  return next;
}
