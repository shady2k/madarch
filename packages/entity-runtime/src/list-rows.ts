import type { OperationContext, OperationDescriptor } from "@madarch/contract-operations";

type RowSetHints = {
  readonly titleField: string;
  readonly keyField?: string;
  readonly badgeColumns?: readonly string[];
};

export function rowSetHints(col: OperationDescriptor["collection"]): RowSetHints {
  const out: { titleField: string; keyField?: string; badgeColumns?: readonly string[] } = {
    titleField: col?.titleField ?? "title",
  };
  if (col?.keyField) out.keyField = col.keyField;
  if (col?.badgeColumns?.length) out.badgeColumns = col.badgeColumns;
  return out;
}

export function readCollectionRows(
  source: OperationDescriptor,
  reads: readonly OperationDescriptor[],
  invoke: NonNullable<OperationContext["invoke"]>,
  input: Readonly<{
    search?: string;
    offset: number;
    limit: number;
    filter?: unknown;
    sort?: unknown;
    relations?: unknown;
  }>,
  signal: AbortSignal,
): Promise<unknown> {
  if (!source.entityType || !reads.some(({ name }) => name === "graph.search"))
    return invoke(source.name, input, signal);
  const { search, ...pagination } = input;
  return invoke("graph.search", { ...pagination, type: source.entityType, ...(search && { query: search }) }, signal);
}
