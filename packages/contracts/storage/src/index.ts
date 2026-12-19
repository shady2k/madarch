import type { ServiceToken } from "@madarch/plugin-api";

interface StorageTransaction {
  query(
    statement: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>> }>;
}

export interface Storage {
  transaction<T>(signal: AbortSignal, work: (tx: StorageTransaction) => Promise<T>): Promise<T>;
  migrate(id: string, checksum: string, work: (tx: StorageTransaction) => Promise<void>): Promise<void>;
}

export const storage: ServiceToken<Storage> = { name: "storage.v1" };
