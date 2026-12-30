import type { ReactNode } from "react";
import { cn, type UiTableLayout } from "@madarch/contract-ui";

const MOBILE_HIDDEN = "hidden lg:table-cell";

function LayoutHeader({ columns, responsive }: Pick<UiTableLayout, "columns" | "responsive">) {
  return (
    <thead
      className={cn(
        "border-b border-line bg-page text-small text-muted",
        responsive === "scroll" ? "" : "sr-only lg:not-sr-only lg:sticky lg:top-0",
      )}
    >
      <tr>
        {columns.map((column) => (
          <th
            key={column.id}
            scope="col"
            className={cn(
              column.cellClass,
              responsive === "scroll" && column === columns[0] && "sticky left-0 z-10 bg-page",
            )}
          >
            {column.label}
          </th>
        ))}
      </tr>
    </thead>
  );
}

export function LayoutTable({ columns, rows, responsive }: UiTableLayout) {
  return (
    <div className={cn("min-w-0", responsive === "scroll" && "overflow-x-auto")}>
      <table className={cn("ui-table-layout w-full text-left", responsive === "scroll" ? "table-auto" : "table-fixed")}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.id} className={cn(column.widthClass, column.hideOnMobile && "hidden lg:table-column")} />
          ))}
        </colgroup>
        <LayoutHeader columns={columns} {...(responsive ? { responsive } : {})} />
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={row.id} data-testid={row.testId}>
              {columns.map((column) => (
                <td
                  key={column.id}
                  className={cn(
                    column.cellClass,
                    column.hideOnMobile && MOBILE_HIDDEN,
                    responsive === "scroll" && column === columns[0] && "sticky left-0 z-10 bg-page",
                  )}
                >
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
