import { operationReceipts, type OperationReceipt } from "@madarch/contract-operation-receipt";
import { storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";

const toEvent = (r: OperationReceipt) => ({
  id: r.id,
  workspaceId: r.workspaceId,
  topic: "operation.receipt",
  entityType: "automation.run",
  entityId: r.runId,
  actor: r.actorId,
  summary: `${r.operation} (${r.outcome})`,
  payload: {
    runId: r.runId,
    automationId: r.automationId,
    actorId: r.actorId,
    operation: r.operation,
    mode: r.mode,
    args: r.safeArgs,
    resultDigest: r.resultDigest,
    outcome: r.outcome,
    timestamp: r.occurredAt,
  },
  occurredAt: r.occurredAt,
});

export function createPostgresOperationReceipts(): Plugin {
  return {
    manifest: {
      id: "operation-receipts-postgres",
      requires: [storage.name],
      provides: [operationReceipts.name],
    },
    setup(ctx): void {
      const log = ctx.get(storage)?.eventLog;
      if (!log) throw new Error("Storage eventLog service unavailable");
      ctx.provide(operationReceipts, {
        append: (receipt, signal) => log.append(undefined, [toEvent(receipt)], signal),
      });
    },
  };
}
