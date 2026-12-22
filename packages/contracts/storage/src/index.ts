import type { ServiceToken } from "@madarch/plugin-api";
export interface StorageTransaction {
  query(
    statement: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>> }>;
}
export interface OutboxEntry {
  readonly key: string;
  readonly payload: string;
}
interface EventLogEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly actor?: string;
  readonly summary?: string;
  readonly payload: unknown;
  readonly occurredAt: string;
}
interface EventLogQuery {
  readonly workspaceId: string;
  readonly topic?: string | undefined;
  readonly entityType?: string | undefined;
  readonly entityId?: string | undefined;
  readonly search?: string | undefined;
  readonly since?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}
type EventLogRecord = EventLogEntry & { readonly seq: number };
export interface Storage {
  transaction<T>(
    signal: AbortSignal,
    // Only pass the handle, never the SQL transaction, to staging consumers.
    work: (tx: StorageTransaction, handle: symbol) => Promise<T>,
  ): Promise<
    | { readonly outcome: "committed"; readonly value: T }
    | { readonly outcome: "rolled_back"; readonly cause: unknown }
    | { readonly outcome: "unknown"; readonly cause: unknown }
  >;
  readonly outbox: {
    initialize(): Promise<void>;
    stage(transaction: symbol, entries: readonly OutboxEntry[]): Promise<void>;
    relay(transaction: symbol, deliver: (payloads: readonly string[]) => Promise<void>): Promise<number>;
    execute(statement: string, params?: readonly unknown[]): ReturnType<StorageTransaction["query"]>;
  };
  readonly eventLog?: {
    initialize(): Promise<void>;
    append(transaction: symbol | undefined, entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void>;
    list(
      q: EventLogQuery,
      signal?: AbortSignal,
    ): Promise<{ readonly items: readonly EventLogRecord[]; readonly cursor?: string }>;
  };
  migrate(id: string, checksum: string, work: (tx: StorageTransaction) => Promise<void>): Promise<void>;
}
export class MigrationChecksumMismatchError extends Error {
  readonly code = "MIGRATION_CHECKSUM_MISMATCH";
  constructor(readonly migrationId: string) {
    super(`Migration checksum mismatch: ${migrationId}`);
  }
}
export const storage: ServiceToken<Storage> = { name: "storage", version: "1.0.0" };
