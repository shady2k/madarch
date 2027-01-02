import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { operationReceipts, type OperationReceipt } from "@madarch/contract-operation-receipt";
import { localizedEvent, eventLog } from "@madarch/contract-event-log";
import type { Plugin } from "@madarch/plugin-api";

const timing = (r: OperationReceipt) => ({
  ...(r.requestId !== undefined && { requestId: r.requestId }),
  ...(r.traceId !== undefined && { traceId: r.traceId }),
  ...(r.spanId !== undefined && { spanId: r.spanId }),
  ...(r.parentSpanId !== undefined && { parentSpanId: r.parentSpanId }),
  ...(r.durationMs !== undefined && { durationMs: r.durationMs }),
  ...(r.title && { title: r.title }),
  ...(r.target && { target: r.target }),
});

const toEvent = (r: OperationReceipt) => ({
  id: r.id,
  workspaceId: r.workspaceId,
  topic: "operation.receipt",
  ...(r.purpose && { purpose: r.purpose }),
  ...(r.runId && { entityType: "automation.run", entityId: r.runId }),
  ...(r.audit && { audit: r.audit }),
  summary: `${r.operation} (${r.outcome})`,
  payload: {
    ...(r.runId && { runId: r.runId }),
    ...(r.automationId && { automationId: r.automationId }),
    ...timing(r),
    operation: r.operation,
    mode: r.mode,
    args: r.safeArgs,
    ...(r.response && { response: r.response }),
    resultDigest: r.resultDigest,
    outcome: r.outcome,
    timestamp: r.occurredAt,
  },
  occurredAt: r.occurredAt,
});

const RECEIPT_EVENTS = [
  localizedEvent("operation.receipt", { en, ru }, false),
  localizedEvent("fill.run.finished", { en, ru }, false),
] as const;

function journalEntries(receipt: OperationReceipt) {
  const entry = toEvent(receipt);
  if (!receipt.run) return [entry];
  const { id: runId, status } = receipt.run;
  return [
    entry,
    {
      id: `fill-finished:${receipt.id}`,
      workspaceId: receipt.workspaceId,
      topic: "fill.run.finished",
      entityId: runId,
      ...(receipt.audit && { audit: receipt.audit }),
      payload: { runId, status },
      occurredAt: receipt.occurredAt,
    },
  ];
}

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
        append: (receipt, signal) => log.append(journalEntries(receipt), signal),
      });
    },
  };
}
