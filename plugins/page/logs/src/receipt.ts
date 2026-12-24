import { record } from "@madarch/contract-ui";

const RECEIPT_SUMMARY_RE = /^([a-z][a-z0-9_.-]*)\s*\(([a-z_]+)\)$/i;

export type ReceiptInfo = { readonly operation?: string; readonly outcome?: string };

const strOrUndef = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function receiptFromSummary(summary?: string): ReceiptInfo | undefined {
  const match = summary ? RECEIPT_SUMMARY_RE.exec(summary.trim()) : null;
  return match?.[1] && match[2] ? { operation: match[1], outcome: match[2].toLowerCase() } : undefined;
}

export function parseReceipt(item: {
  readonly topic: string;
  readonly summary?: string;
  readonly payload?: unknown;
}): ReceiptInfo | undefined {
  if (item.topic !== "operation.receipt") return undefined;
  const p = record(item.payload);
  const [operation, outcome] = [strOrUndef(p?.operation), strOrUndef(p?.outcome)];
  if (!operation && !outcome) return receiptFromSummary(item.summary);
  return { ...(operation ? { operation } : {}), ...(outcome ? { outcome } : {}) };
}
