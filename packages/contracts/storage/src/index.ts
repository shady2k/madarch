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

export interface Storage {
  transaction<T>(
    signal: AbortSignal,
    work: (tx: StorageTransaction) => Promise<T>,
  ): Promise<
    | { readonly outcome: "committed"; readonly value: T }
    | { readonly outcome: "rolled_back"; readonly cause: unknown }
    | { readonly outcome: "unknown"; readonly cause: unknown }
  >;
  readonly outbox: {
    initialize(): Promise<void>;
    stage(transaction: object, entries: readonly OutboxEntry[]): Promise<void>;
    relay(tx: StorageTransaction, deliver: (payloads: readonly string[]) => Promise<void>): Promise<number>;
    /** Broker-owned statements, using the storage pool without wrapping broker-managed transactions. */
    execute(statement: string, params?: readonly unknown[]): ReturnType<StorageTransaction["query"]>;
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
