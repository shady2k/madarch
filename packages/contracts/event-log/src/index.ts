import type { Audit } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";

export interface EventLogEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
  readonly entityType?: string;
  readonly entityId?: string;
  /** Legacy rows only. */
  readonly actor?: string;
  readonly audit?: Audit;
  readonly summary?: string;
  readonly payload: unknown;
  readonly occurredAt: string;
}

interface EventLogAppender {
  append(entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void>;
}

export const eventLog: ServiceToken<EventLogAppender> = { name: "eventLog", version: "1.0.0" };
