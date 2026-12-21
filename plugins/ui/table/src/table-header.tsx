import type { ReactElement } from "react";
import { cn, type UiComponentContext } from "@madarch/contract-ui";
import { cellVisibility, headerLabel } from "./table-config.ts";

const TABLE_HEAD = "border-b border-line bg-[var(--surface-subtle)] text-meta uppercase tracking-wide text-muted";
const HEAD_CELL = "px-2 py-2 font-medium md:px-3";

export function TableHeaderRow(p: {
  readonly context: UiComponentContext;
  readonly columns: readonly string[];
  readonly operation?: string;
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly stickyHeader: boolean;
}): ReactElement {
  return (
    <thead className={cn(TABLE_HEAD, p.stickyHeader && "sticky top-0 z-10")}>
      <tr>
        {p.columns.map((column, colIdx) => (
          <th key={column} scope="col" className={cn(HEAD_CELL, cellVisibility(column, colIdx))}>
            {headerLabel(p.context, p.operation, column, p.columnLabels)}
          </th>
        ))}
      </tr>
    </thead>
  );
}
