import { record } from "@madarch/contract-ui";
import type { EventItem } from "./event-row.tsx";

const RECEIPT_SUMMARY_RE = /^([a-z][a-z0-9_.-]*)\s*\(([a-z_]+)\)$/i;

export type ReceiptInfo = { readonly operation?: string; readonly outcome?: string };

function receiptFromSummary(summary?: string): ReceiptInfo | undefined {
  const match = summary ? RECEIPT_SUMMARY_RE.exec(summary.trim()) : null;
  return match?.[1] && match[2] ? { operation: match[1], outcome: match[2].toLowerCase() } : undefined;
}

export function parseReceipt(item: Pick<EventItem, "topic" | "summary" | "payload">): ReceiptInfo | undefined {
  if (item.topic !== "operation.receipt") return undefined;
  const { operation: rawOperation, outcome: rawOutcome } = record(item.payload) ?? {};
  const operation = typeof rawOperation === "string" ? rawOperation : undefined;
  const outcome = typeof rawOutcome === "string" ? rawOutcome : undefined;
  if (!operation && !outcome) return receiptFromSummary(item.summary);
  return receiptFields(operation, outcome);
}

function receiptFields(operation: string | undefined, outcome: string | undefined): ReceiptInfo {
  return { ...(operation ? { operation } : {}), ...(outcome ? { outcome } : {}) };
}
