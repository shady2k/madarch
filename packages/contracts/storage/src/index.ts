import type { ServiceToken } from "@madarch/plugin-api";

export interface Storage {
  transaction<T>(signal: AbortSignal, work: (tx: unknown) => Promise<T>): Promise<T>;
  migrate(id: string, checksum: string, work: (tx: unknown) => Promise<void>): Promise<void>;
}

export const storage: ServiceToken<Storage> = { name: "storage.v1" };
