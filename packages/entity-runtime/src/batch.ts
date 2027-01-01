import type { Change, Graph } from "@madarch/contract-graph";
import { batchSnapshot, fold, safeApply, type Access, type RecordData, type Snapshot } from "./graph.ts";
import { closed, nonBlank, integerInput } from "./input-schema.ts";
import { record, string } from "./schema.ts";

const MAX_BATCH = 200;
const count = integerInput(0, Number.MAX_SAFE_INTEGER);
export function batchInput(row: ReturnType<typeof closed>) {
  const { requestId, ...properties } = row.properties;
  const items = {
    type: "array",
    minItems: 1,
    maxItems: MAX_BATCH,
    items: closed(
      properties,
      row.required.filter((k) => k !== "requestId"),
    ),
  } as const;
  const progress = closed({ runId: nonBlank, producerId: nonBlank, processed: count, total: count }, [
    "runId",
    "producerId",
    "processed",
    "total",
  ]);
  return closed({ requestId: requestId ?? nonBlank, items, progress }, ["requestId", "items", "progress"]);
}
export function batchEntries(i: RecordData): RecordData[] {
  const rows = i["items"];
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_BATCH) throw new Error("Invalid batch items");
  return rows.map(record);
}
// Verification timestamps drift when the same producer result is retried.
const evidenceIntent = (value: unknown) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(record(value)).filter(([key]) => key !== "verifiedAt"));
};
const intentOf = (row: RecordData) =>
  Object.fromEntries(
    Object.entries(row)
      .filter(([key]) => key !== "verifiedAt" && key !== "validFrom")
      .map(([key, value]) => [key, key === "evidence" || key === "ownerEvidence" ? evidenceIntent(value) : value]),
  );
type Progress = NonNullable<Parameters<Graph["apply"]>[5]>["progress"];
function progressOf(input: RecordData): Progress {
  const { runId, producerId, processed, total } = record(input["progress"]);
  if (
    typeof processed !== "number" ||
    typeof total !== "number" ||
    !Number.isSafeInteger(processed) ||
    !Number.isSafeInteger(total) ||
    processed < 1 ||
    processed > total
  )
    throw new Error("Invalid batch progress");
  return { runId: string(runId), producerId: string(producerId), processed, total };
}
interface BatchPlanEntry {
  readonly changes: readonly Change[];
  readonly item: { readonly id: string; readonly changed: boolean };
}
export interface Prepared<T> extends BatchPlanEntry {
  readonly value: T;
}
export function remember<T extends BatchPlanEntry>(snap: Snapshot, p: T): T {
  for (const change of p.changes) fold(snap, change);
  return p;
}
export function commitBatch(
  g: Graph,
  a: Access,
  i: RecordData,
  ids: readonly string[],
  plan: (s: Snapshot) => readonly BatchPlanEntry[],
) {
  const progress = progressOf(i);
  const items = batchEntries(i);
  if (progress.processed < items.length) throw new Error("Invalid batch progress");
  return safeApply(g, a.scope, string(i["requestId"]), [], a.signal, undefined, {
    ids,
    intent: items.map(intentOf),
    progress,
    prepare(rows) {
      const entries = plan(batchSnapshot(rows));
      return { changes: entries.flatMap((p) => p.changes), items: entries.map((p) => p.item) };
    },
  });
}
