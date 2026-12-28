import type { Audit, SafeJson } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";
/** Operation receipt response summary and optional redacted, size-bounded body. */
export type ReceiptResponse = {
  readonly kind: "aborted" | "validation" | "denied" | "internal" | "object" | "array" | "value" | "empty";
  readonly body?: SafeJson;
  readonly truncated?: boolean;
  readonly originalBytes?: number;
};

export interface OperationReceipt {
  readonly id: string;
  readonly workspaceId: string;
  readonly audit?: Audit;
  readonly runId?: string;
  readonly automationId?: string;
  readonly operation: string;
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
