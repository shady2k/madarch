import type { OperationDescriptor } from "@madarch/contract-operations";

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
