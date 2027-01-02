import type { PostgresWorkspaceStorageOptions } from "@madarch/plugin-workspace-storage";

export type WorkspaceSqlTx = Parameters<NonNullable<PostgresWorkspaceStorageOptions["onBeforeDelete"]>>[0];

const WORKSPACE_SCOPED_DELETES: readonly { readonly table: string; readonly sql: string }[] = [
  { table: "madarch_graph_justifications", sql: "DELETE FROM madarch_graph_justifications WHERE graph_id = $1" },
  { table: "madarch_graph_receipts", sql: "DELETE FROM madarch_graph_receipts WHERE graph_id = $1" },
  { table: "madarch_graph_revisions", sql: "DELETE FROM madarch_graph_revisions WHERE graph_id = $1" },
  { table: "madarch_events", sql: "DELETE FROM madarch_events WHERE workspace_id = $1" },
  { table: "automation_progress", sql: "DELETE FROM automation_progress WHERE workspace_id = $1" },
  { table: "automation_runs", sql: "DELETE FROM automation_runs WHERE workspace_id = $1" },
  { table: "automation_rules", sql: "DELETE FROM automation_rules WHERE workspace_id = $1" },
  { table: "ai_agent_presets", sql: "DELETE FROM ai_agent_presets WHERE workspace_id = $1" },
  { table: "ai_budget_reservations", sql: "DELETE FROM ai_budget_reservations WHERE workspace_id = $1" },
  { table: "ai_workspace_policies", sql: "DELETE FROM ai_workspace_policies WHERE workspace_id = $1" },
  {
    table: "auth_access_tokens",
    sql: "DELETE FROM auth_access_tokens WHERE grant_id IN (SELECT id FROM auth_oauth_grants WHERE workspace_id = $1)",
  },
  {
    table: "auth_refresh_tokens",
    sql: "DELETE FROM auth_refresh_tokens WHERE grant_id IN (SELECT id FROM auth_oauth_grants WHERE workspace_id = $1)",
  },
  { table: "auth_oauth_grants", sql: "DELETE FROM auth_oauth_grants WHERE workspace_id = $1" },
  { table: "auth_oauth_codes", sql: "DELETE FROM auth_oauth_codes WHERE workspace_id = $1" },
  { table: "auth_delegated_tokens", sql: "DELETE FROM auth_delegated_tokens WHERE workspace_id = $1" },
  { table: "auth_pairing_requests", sql: "DELETE FROM auth_pairing_requests WHERE workspace_id = $1" },
];

export async function purgeWorkspaceRowsInTx(tx: WorkspaceSqlTx, workspaceId: string): Promise<void> {
  for (const { table, sql } of WORKSPACE_SCOPED_DELETES) {
    const reg = await tx.query("SELECT to_regclass($1) AS oid", [table]);
    if (reg.rows[0]?.oid) await tx.query(sql, [workspaceId]);
  }
}
