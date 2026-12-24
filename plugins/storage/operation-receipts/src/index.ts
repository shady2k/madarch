import { operationReceipts, type OperationReceipt } from "@madarch/contract-operation-receipt";
import { eventLog } from "@madarch/contract-event-log";
import type { Plugin } from "@madarch/plugin-api";

const toEvent = (r: OperationReceipt) => ({
  id: r.id,
  workspaceId: r.workspaceId,
  topic: "operation.receipt",
  ...(r.runId && { entityType: "automation.run", entityId: r.runId }),
  ...(r.audit && { audit: r.audit }),
  summary: `${r.operation} (${r.outcome})`,
  payload: {
    ...(r.runId && { runId: r.runId }),
    ...(r.automationId && { automationId: r.automationId }),
    operation: r.operation,
    mode: r.mode,
    args: r.safeArgs,
    resultDigest: r.resultDigest,
    outcome: r.outcome,
    timestamp: r.occurredAt,
  },
  occurredAt: r.occurredAt,
});

const RECEIPT_EVENTS = [
  {
    slot: "event",
    id: "operation.receipt",
    description: "An operation execution receipt was recorded",
    triggerable: false,
    locales: {
      en: { title: "Operation", description: "An operation execution receipt was recorded" },
      ru: { title: "Операция" },
    },
  },
] as const;

export function createPostgresOperationReceipts(): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "operation-receipts-postgres",
      requires: [eventLog],
      provides: [{ ...operationReceipts, extensions: RECEIPT_EVENTS }],
    },
    setup(ctx): void {
      const log = ctx.get(eventLog);
      if (!log) throw new Error("Storage eventLog service unavailable");
      ctx.provide(operationReceipts, {
        append: (receipt, signal) => log.append([toEvent(receipt)], signal),
      });
    },
  };
}
