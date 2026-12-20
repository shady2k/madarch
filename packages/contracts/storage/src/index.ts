import type { ServiceToken } from "@madarch/plugin-api";

interface StorageTransaction {
  query(
    statement: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>> }>;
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
  migrate(id: string, checksum: string, work: (tx: StorageTransaction) => Promise<void>): Promise<void>;
}

export class MigrationChecksumMismatchError extends Error {
  readonly code = "MIGRATION_CHECKSUM_MISMATCH";

  constructor(readonly migrationId: string) {
    super(`Migration checksum mismatch: ${migrationId}`);
  }
}

export const storage: ServiceToken<Storage> = { name: "storage", version: "1.0.0" };
