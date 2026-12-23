import type { ServiceToken } from "@madarch/plugin-api";
type SafeJson = string | number | boolean | null | readonly SafeJson[] | { readonly [key: string]: SafeJson };
export interface OperationReceipt {
  readonly id: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly automationId: string;
  readonly actorId: string;
  readonly operation: string;
  readonly mode: "write";
  readonly outcome: "committed" | "rolled_back" | "unknown";
  readonly safeArgs: SafeJson;
  readonly resultDigest: string;
  readonly occurredAt: string;
}
export interface ReceiptSink {
  append(receipt: OperationReceipt, signal: AbortSignal): Promise<void> | void;
}
export const operationReceipts: ServiceToken<ReceiptSink> = { name: "operations.receipts", version: "1.0.0" };
