import { storageGrant } from "@madarch/plugin-postgres";

export interface WorkspaceSqlTx {
  query(
    statement: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>> }>;
}

export interface WorkspaceSqlStorage {
  transaction<T>(
    signal: AbortSignal,
    work: (tx: WorkspaceSqlTx, handle: symbol) => Promise<T>,
  ): Promise<
    | { readonly outcome: "committed"; readonly value: T }
    | { readonly outcome: "rolled_back"; readonly cause: unknown }
    | { readonly outcome: "unknown"; readonly cause: unknown }
  >;
}

type KernelStorageUser = {
  use<R>(token: typeof storageGrant, work: (svc: WorkspaceSqlStorage) => R | Promise<R>): Promise<R>;
};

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

export async function purgeWorkspaceRows(
  storage: WorkspaceSqlStorage,
  workspaceId: string,
  signal: AbortSignal,
): Promise<void> {
  const result = await storage.transaction(signal, (tx) => purgeWorkspaceRowsInTx(tx, workspaceId));
  if (result.outcome !== "committed") {
    throw result.cause instanceof Error ? result.cause : new Error("Failed to purge workspace data");
  }
}

export async function purgeWorkspacePostgres(
  kernel: KernelStorageUser,
  workspaceId: string,
  signal: AbortSignal,
): Promise<void> {
  await kernel.use(storageGrant, (storage) => purgeWorkspaceRows(storage, workspaceId, signal));
}
