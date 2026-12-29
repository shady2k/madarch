import { storage, type Storage, type StorageTransaction } from "@madarch/contract-storage";
import {
  workspaceState,
  type RawWorkspaceRecord,
  type WorkspaceDiskState,
  type WorkspaceStateStore,
} from "@madarch/contract-workspace-state";
import type { Plugin } from "@madarch/plugin-api";
import { migrateWorkspaceSettings } from "./postgres-settings.ts";

interface SettingsRow {
  readonly workspace_id: string;
  readonly record: RawWorkspaceRecord;
  readonly sources: readonly unknown[] | null;
  readonly last_opened_at: string | Date | null;
}

const NO_ABORT = () => new AbortController().signal;
const NEXT_OPENED_AT_SQL =
  "(SELECT GREATEST(COALESCE(max(last_opened_at), to_timestamp(0)) + interval '1 microsecond', now()) FROM madarch_workspace_settings)";

function toIsoTime(value: string | Date | null): number {
  if (!value) return -1;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : -1;
}

function rowsToState(rows: readonly SettingsRow[]): WorkspaceDiskState {
  const workspaces: RawWorkspaceRecord[] = [];
  const sources: Record<string, readonly unknown[]> = {};
  let lastWorkspaceId: string | null = null;
  let lastMs = -1;
  for (const row of rows) {
    if (row.record.id !== row.workspace_id) continue;
    workspaces.push(row.record);
    if (Array.isArray(row.sources)) sources[row.workspace_id] = row.sources;
    const ms = toIsoTime(row.last_opened_at);
    if (ms > lastMs) {
      lastMs = ms;
      lastWorkspaceId = row.workspace_id;
    }
  }
  return {
    lastWorkspaceId,
    workspaces,
    ...(Object.keys(sources).length > 0 ? { sources } : {}),
  };
}

const cloneState = (state: WorkspaceDiskState): WorkspaceDiskState => structuredClone(state);

function isSettingsRow(row: unknown): row is SettingsRow {
  return (
    typeof row === "object" &&
    row !== null &&
    typeof (row as { workspace_id?: unknown }).workspace_id === "string" &&
    typeof (row as { record?: unknown }).record === "object" &&
    (row as { record?: unknown }).record !== null
  );
}

async function readAllRows(tx: StorageTransaction, lock: boolean): Promise<SettingsRow[]> {
  const suffix = lock ? " FOR UPDATE" : "";
  const { rows } = await tx.query(
    `SELECT workspace_id, record, sources, last_opened_at FROM madarch_workspace_settings ORDER BY workspace_id${suffix}`,
  );
  const out: SettingsRow[] = [];
  for (const row of rows) {
    if (isSettingsRow(row)) out.push(row);
  }
  return out;
}

function sourcesOf(state: WorkspaceDiskState, workspaceId: string): readonly unknown[] | null {
  if (!state.sources || !Object.hasOwn(state.sources, workspaceId)) return null;
  const items = state.sources[workspaceId];
  return Array.isArray(items) ? items : null;
}

async function upsertRow(
  tx: StorageTransaction,
  id: string,
  exists: boolean,
  recordJson: string,
  sourcesJson: string | null,
  isLastTarget: boolean,
): Promise<void> {
  if (!exists) {
    await tx.query(
      `INSERT INTO madarch_workspace_settings (workspace_id, record, sources, last_opened_at)
       VALUES ($1, $2::jsonb, $3::jsonb, CASE WHEN $4::boolean THEN ${NEXT_OPENED_AT_SQL} ELSE NULL END)`,
      [id, recordJson, sourcesJson, isLastTarget],
    );
    return;
  }
  const stamp = isLastTarget ? `, last_opened_at = ${NEXT_OPENED_AT_SQL}` : "";
  await tx.query(
    `UPDATE madarch_workspace_settings SET record = $2::jsonb, sources = $3::jsonb${stamp} WHERE workspace_id = $1`,
    [id, recordJson, sourcesJson],
  );
}

interface DiffEntry {
  readonly id: string;
  readonly exists: boolean;
  readonly recordJson: string;
  readonly sourcesJson: string | null;
  readonly isLastTarget: boolean;
}

function computeDiff(before: WorkspaceDiskState, after: WorkspaceDiskState): DiffEntry[] {
  const prevById = new Map(before.workspaces.map((ws) => [ws.id, JSON.stringify(ws)]));
  const prevSourcesById = new Map(before.workspaces.map((ws) => [ws.id, JSON.stringify(sourcesOf(before, ws.id))]));
  const lastChanged = after.lastWorkspaceId !== before.lastWorkspaceId;
  const entries: DiffEntry[] = [];
  for (const ws of after.workspaces) {
    const nextRecordJson = JSON.stringify(ws);
    const nextSources = sourcesOf(after, ws.id);
    const nextSourcesJson = nextSources ? JSON.stringify(nextSources) : null;
    const isLastTarget = lastChanged && after.lastWorkspaceId === ws.id;
    const changed =
      prevById.get(ws.id) !== nextRecordJson ||
      prevSourcesById.get(ws.id) !== JSON.stringify(nextSources) ||
      isLastTarget;
    if (changed) {
      entries.push({
        id: ws.id,
        exists: prevById.has(ws.id),
        recordJson: nextRecordJson,
        sourcesJson: nextSourcesJson,
        isLastTarget,
      });
    }
  }
  return entries;
}

async function lockRowsById(tx: StorageTransaction, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await tx.query(
    `SELECT workspace_id FROM madarch_workspace_settings WHERE workspace_id = ANY($1::text[]) ORDER BY workspace_id FOR UPDATE`,
    [[...ids]],
  );
}

export interface PostgresWorkspaceStorageOptions {
  /** Called inside the same transaction right before deleting removed workspace rows from madarch_workspace_settings. */
  onBeforeDelete?: (
    tx: {
      query(
        statement: string,
        params?: readonly unknown[],
      ): Promise<{ readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>> }>;
    },
    removedIds: readonly string[],
  ) => Promise<void>;
}

interface StoreRef {
  svc?: Storage;
  cached: WorkspaceDiskState;
}

function createPgWorkspaceStore(ref: StoreRef, options?: PostgresWorkspaceStorageOptions): WorkspaceStateStore {
  return {
    read: () => cloneState(ref.cached),
    transact: () => {
      throw new Error("PostgreSQL workspace storage requires transactAsync");
    },
    async transactAsync<T>(_file: string, change: (state: WorkspaceDiskState) => T, signal?: AbortSignal): Promise<T> {
      const { svc } = ref;
      if (!svc) throw new Error("Workspace PostgreSQL storage unavailable");
      let nextCached: WorkspaceDiskState | undefined;
      const result = await svc.transaction(signal ?? NO_ABORT(), async (tx) => {
        const before = rowsToState(await readAllRows(tx, false));
        const draft = cloneState(before);
        const value = change(draft);
        const diff = computeDiff(before, draft);
        const afterIds = new Set(draft.workspaces.map((ws) => ws.id));
        const removedIds = before.workspaces.filter((ws) => !afterIds.has(ws.id)).map((ws) => ws.id);
        const existingIds = diff.filter((entry) => entry.exists).map((entry) => entry.id);
        await lockRowsById(tx, [...existingIds, ...removedIds]);
        if (removedIds.length) {
          await options?.onBeforeDelete?.(tx, removedIds);
          await tx.query("DELETE FROM madarch_workspace_settings WHERE workspace_id = ANY($1::text[])", [removedIds]);
        }
        for (const entry of diff) {
          await upsertRow(tx, entry.id, entry.exists, entry.recordJson, entry.sourcesJson, entry.isLastTarget);
        }
        nextCached = draft;
        return value;
      });
      if (result.outcome !== "committed") {
        throw result.cause instanceof Error ? result.cause : new Error("Workspace settings transaction failed");
      }
      if (nextCached) ref.cached = cloneState(nextCached);
      return result.value;
    },
  };
}

export function createPostgresWorkspaceStorage(options?: PostgresWorkspaceStorageOptions) {
  const ref: StoreRef = { cached: { lastWorkspaceId: null, workspaces: [] } };
  const store = createPgWorkspaceStore(ref, options);
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "workspace-storage", requires: [storage], provides: [workspaceState] },
    async setup(ctx) {
      const resolved = ctx.get(storage);
      if (!resolved) throw new Error("Storage service unavailable");
      await migrateWorkspaceSettings(resolved);
      const initial = await resolved.transaction(ctx.signal, async (tx) => rowsToState(await readAllRows(tx, false)));
      if (initial.outcome !== "committed") throw new Error("Could not load workspace settings from PostgreSQL");
      ref.svc = resolved;
      ref.cached = cloneState(initial.value);
      ctx.provide(workspaceState, store);
    },
  };
  return { plugin, storage: store };
}
