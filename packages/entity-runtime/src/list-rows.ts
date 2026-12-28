import type { OperationDescriptor, Operations } from "@madarch/contract-operations";
import { isRecord } from "./graph.ts";

const PAGE_SIZE = 200;

function readPage(raw: unknown): { items: readonly unknown[]; total?: number } {
  if (Array.isArray(raw)) return { items: raw as readonly unknown[] };
  if (!isRecord(raw) || !Array.isArray(raw["items"])) return { items: [] };
  const total = raw["total"];
  return { items: raw["items"] as readonly unknown[], ...(typeof total === "number" ? { total } : {}) };
}

export async function readListRows(
  invoke: Operations["invoke"],
  operation: string,
  signal: AbortSignal,
): Promise<readonly unknown[]> {
  const rows: unknown[] = [];
  for (;;) {
    signal.throwIfAborted();
    const { items, total } = readPage(await invoke(operation, { limit: PAGE_SIZE, offset: rows.length }, signal));
    for (const item of items) rows.push(item);
    if (total === undefined || rows.length >= total) return rows;
    if (items.length === 0) throw new Error("Source returned an incomplete list");
  }
}

type RowSetHints = {
  readonly titleField: string;
  readonly keyField?: string;
  readonly badgeColumns?: readonly string[];
  readonly labelListFields?: readonly string[];
};

function projectedField(
  columns: readonly string[] | undefined,
  declared: string | undefined,
  alias: string,
): string | undefined {
  if (declared && columns?.includes(declared)) return declared;
  if (columns?.includes(alias)) return alias;
  return declared;
}

export function rowSetHints(col: OperationDescriptor["collection"]): RowSetHints {
  if (!col) return { titleField: "title" };
  const titleField = projectedField(col.columns, col.titleField, "title") ?? "title";
  const keyField = projectedField(col.columns, col.keyField, "shortId");
  return {
    titleField,
    ...(keyField ? { keyField } : {}),
    ...(col.badgeColumns?.length ? { badgeColumns: col.badgeColumns } : {}),
    ...(col.labelListFields?.length ? { labelListFields: col.labelListFields } : {}),
  };
}
