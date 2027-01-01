import type { EventPurpose } from "@madarch/contract-event-log";
import type { Audit, AuditRunResult, AuditTarget, SafeJson } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";
/** Closed vocabulary only: no handler text, keys or values belong in the journal. */
type ReceiptValidationIssue = {
  readonly path: string;
  readonly code: string;
  readonly expected?: string;
  readonly received?: string;
  readonly message: string;
  readonly fix: string;
};
/** Operation receipt response summary and optional redacted, size-bounded body. */
export type ReceiptResponse = {
  readonly kind: "aborted" | "validation" | "denied" | "internal" | "object" | "array" | "value" | "empty";
  readonly code?: string;
  readonly message?: string;
  readonly issues?: readonly ReceiptValidationIssue[];
  readonly body?: SafeJson;
  readonly truncated?: boolean;
  readonly originalBytes?: number;
};

export interface OperationReceipt {
  readonly purpose?: EventPurpose | undefined;
  readonly id: string;
  readonly workspaceId: string;
  readonly audit?: Audit;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly parentSpanId?: string;
  readonly requestId?: string;
  readonly durationMs?: number;
  readonly runId?: string;
  readonly automationId?: string;
  readonly operation: string;
  readonly title?: Readonly<Record<string, Readonly<{ title: string }>>>;
  readonly target?: AuditTarget;
  readonly run?: AuditRunResult;
  readonly mode: "read" | "write";
  readonly outcome: "committed" | "rolled_back" | "unknown" | "denied" | "failed" | "aborted";
  readonly safeArgs: SafeJson;
  readonly response?: ReceiptResponse;
  readonly resultDigest: string;
  readonly occurredAt: string;
}
export interface ReceiptSink {
  append(receipt: OperationReceipt, signal: AbortSignal): Promise<void> | void;
}
export const operationReceipts: ServiceToken<ReceiptSink> = { name: "operations.receipts", version: "1.0.0" };
