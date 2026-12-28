import type { ReactNode } from "react";
import { cn, type UiTableLayout } from "@madarch/contract-ui";

const MOBILE_HIDDEN = "hidden lg:table-cell";

function LayoutHeader({ columns }: Pick<UiTableLayout, "columns">) {
  return (
    <thead className="sr-only border-b border-line bg-page text-small text-muted lg:not-sr-only lg:sticky lg:top-0">
      <tr>
        {columns.map((column) => (
          <th key={column.id} scope="col" className={column.cellClass}>
            {column.label}
          </th>
        ))}
      </tr>
    </thead>
  );
}

export function LayoutTable({ columns, rows }: UiTableLayout) {
  return (
    <div className="min-w-0 lg:max-h-60 lg:overflow-y-auto">
      <table className="ui-table-layout w-full table-fixed text-left">
        <colgroup>
          {columns.map((column) => (
            <col key={column.id} className={cn(column.widthClass, column.hideOnMobile && "hidden lg:table-column")} />
          ))}
        </colgroup>
        <LayoutHeader columns={columns} />
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={row.id} data-testid={row.testId}>
              {columns.map((column) => (
                <td key={column.id} className={cn(column.cellClass, column.hideOnMobile && MOBILE_HIDDEN)}>
                  {row.cells[column.id] as ReactNode}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
