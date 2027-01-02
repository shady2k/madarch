import type { EventOperationCode, EventPresentation, EventResultCode } from "@madarch/contract-event-log";
import type { EventLogEntry } from "@madarch/contract-event-log";
import type { ServiceToken } from "@madarch/plugin-api";
type SqlValue =
  | string
  | number
  | boolean
  | bigint
  | null
  | undefined
  | Date
  | Uint8Array
  | readonly SqlValue[]
  | { readonly [key: string]: SqlValue };
export interface StorageTransaction {
  query(
    statement: string,
    params?: readonly SqlValue[],
  ): Promise<{ readonly rows: ReadonlyArray<Readonly<Record<string, SqlValue>>> }>;
}
export interface OutboxEntry {
  readonly key: string;
  readonly payload: string;
  readonly coalesce?: boolean;
}
interface EventLogQuery {
  readonly id?: string | undefined;
  readonly workspaceId: string;
  readonly topic?: string | undefined;
  readonly entityType?: string | undefined;
  readonly entityId?: string | undefined;
  readonly search?: string | undefined;
  readonly category?: "changes" | "runs" | "errors" | "technical" | "all" | undefined;
  readonly outcome?: EventResultCode | undefined;
  readonly operation?: EventOperationCode | undefined;
  readonly runId?: string | undefined;
  readonly actor?: string | undefined;
  readonly via?: string | undefined;
  readonly until?: string | undefined;
  readonly since?: string | undefined;
  readonly cursor?: string | undefined;
  readonly afterSnapshot?: string | undefined;
  readonly limit?: number | undefined;
}
type EventLogRecord = EventLogEntry & {
  readonly seq: number;
  readonly presentation?: EventPresentation;
  readonly groupEvents?: readonly EventLogRecord[];
};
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
    execute: StorageTransaction["query"];
  };
  readonly eventLog?: {
    initialize(): Promise<void>;
    append(transaction: symbol | undefined, entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void>;
    list(
      q: EventLogQuery,
      signal?: AbortSignal,
    ): Promise<{
      readonly items: readonly EventLogRecord[];
      readonly cursor?: string;
      readonly snapshot?: string;
      readonly total?: number;
    }>;
  };
  migrate(id: string, checksum: string, work: (tx: StorageTransaction) => Promise<void>): Promise<void>;
}
export class MigrationChecksumMismatchError extends Error {
  readonly code = "MIGRATION_CHECKSUM_MISMATCH";
  constructor(readonly migrationId: string) {
    super(`Migration checksum mismatch: ${migrationId}`);
  }
}
export const storage: ServiceToken<Storage> = {
  name: "storage",
  version: "1.0.0",
  contract: {
    requiredMethods: ["transaction", "migrate", "outbox.initialize", "outbox.stage", "outbox.relay", "outbox.execute"],
    nested: ["outbox", "eventLog"],
    controls: {
      transaction: { 0: "signal", 1: "callback" },
      migrate: { 2: "callback" },
      "outbox.stage": { 0: "handle" },
      "outbox.relay": { 0: "handle", 1: "callback" },
      "eventLog.append": { 0: "handle", 2: "signal" },
      "eventLog.list": { 1: "signal" },
    },
  },
};
