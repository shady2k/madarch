import type { StorageTransaction } from "@madarch/contract-storage";

export type Row = Awaited<ReturnType<StorageTransaction["query"]>>["rows"][number];

export function date(value: Row[string]): string {
  if (!(value instanceof Date)) throw new TypeError("Expected a PostgreSQL timestamp");
  return value.toISOString();
}

export function optionalDate(value: Row[string]): string | null {
  return value === null ? null : date(value);
}
