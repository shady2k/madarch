import type { UiDependencyNode } from "@madarch/contract-ui";
import {} from "@madarch/contract-ui";

export interface TokenUsageRow {
  readonly provider: string | null;
  readonly model: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly totalTokens: number | null;
}

export interface RunLogEntry {
  readonly id: string;
  readonly at: string;
  readonly level: "debug" | "info" | "warn" | "error";
  readonly source: string;
  readonly message: string;
  readonly detail?: string;
}

export interface RunProgressSnapshot {
  readonly title: string;
  readonly run?: {
    readonly runId: string;
    readonly status:
      | "queued"
      | "running"
      | "completed"
      | "partial"
      | "failed"
      | "cancelled"
      | "skipped"
      | "denied"
      | "revoked"
      | "unknown";
    readonly initiator?: string;
    readonly trigger?: "manual" | "event" | "schedule";
    readonly ruleRevision?: string;
    readonly queuedAt?: string;
    readonly startedAt?: string;
    readonly finishedAt?: string;
    readonly error?: string;
  };
  readonly selectedTypes?: readonly string[];
  readonly sources?: readonly string[];
  readonly nodes?: readonly UiDependencyNode[];
  readonly usage?: readonly TokenUsageRow[];
  readonly budget?: { readonly maxTokens?: number };
  readonly counters?: {
    readonly created: number;
    readonly updated: number;
    readonly deleted: number;
    readonly fresh: number;
    readonly skipped: number;
    readonly failed: number;
  };
  readonly logs?: readonly RunLogEntry[];
}
