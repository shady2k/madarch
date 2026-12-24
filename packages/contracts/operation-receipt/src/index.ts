import type { Audit, SafeJson } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";
export interface OperationReceipt {
  readonly id: string;
  readonly workspaceId: string;
  readonly audit?: Audit;
  readonly runId?: string;
  readonly automationId?: string;
  readonly operation: string;
  readonly mode: "read" | "write";
  readonly outcome: "committed" | "rolled_back" | "unknown" | "denied" | "failed";
  readonly safeArgs: SafeJson;
  readonly resultDigest: string;
  readonly occurredAt: string;
}
export interface ReceiptSink {
  append(receipt: OperationReceipt, signal: AbortSignal): Promise<void> | void;
}
export const operationReceipts: ServiceToken<ReceiptSink> = { name: "operations.receipts", version: "1.0.0" };
