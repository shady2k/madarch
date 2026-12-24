import { useState, type ReactElement } from "react";
import { cn, type UiButtonProps, type UiComponentContext, type UiIconProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { cellVisibility, headerLabel, type TableSort } from "./table-config.ts";

const TABLE_HEAD = "border-b border-line bg-[var(--surface-subtle)] text-meta uppercase tracking-wide text-muted";
const HEAD_CELL = "px-2 py-2 font-medium md:px-3";

function SortableHeaderCell(p: {
  readonly context: UiComponentContext;
  readonly column: string;
  readonly label: string;
  readonly sort?: TableSort;
  readonly sortable: boolean;
  readonly onSort?: (field: string) => void;
}): ReactElement {
  if (!p.onSort || !p.sortable) return <span>{p.label}</span>;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Icon = p.context.component<UiIconProps>("ui.icon");
  const sortDir = p.sort?.field === p.column ? p.sort.direction : undefined;
  const iconName = sortDir === "desc" ? "arrow-down" : sortDir === "asc" ? "arrow-up" : "arrow-up-down";
  const onSort = p.onSort;
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      className="inline-flex items-center gap-1 text-left font-medium uppercase tracking-wide text-muted hover:text-ink"
      data-testid={`table-sort-${p.column}`}
      onClick={() => {
        onSort(p.column);
      }}
    >
      <span>{p.label}</span>
      <Icon name={iconName} size={12} className="shrink-0" />
    </Button>
  );
}

function HeaderCell(p: {
  readonly context: UiComponentContext;
  readonly column: string;
  readonly colIdx: number;
  readonly operation?: string;
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly mobileColumns: ReadonlySet<string>;
  readonly sort?: TableSort;
  readonly sortableColumns?: ReadonlySet<string>;
  readonly onSort?: (field: string) => void;
}): ReactElement {
  const sortable = !p.sortableColumns || p.sortableColumns.has(p.column.toLowerCase());
  const ariaSort = p.sort?.field === p.column ? (p.sort.direction === "desc" ? "descending" : "ascending") : undefined;
  return (
    <th
      key={p.column}
      scope="col"
      aria-sort={ariaSort}
      className={cn(HEAD_CELL, cellVisibility(p.column, p.colIdx, p.mobileColumns))}
    >
      <SortableHeaderCell
        context={p.context}
        column={p.column}
        label={headerLabel(p.context, p.operation, p.column, p.columnLabels)}
        sortable={sortable}
        {...(p.sort ? { sort: p.sort } : {})}
        {...(p.onSort ? { onSort: p.onSort } : {})}
      />
    </th>
  );
}

export function TableHeaderRow(p: {
  readonly context: UiComponentContext;
  readonly columns: readonly string[];
  readonly operation?: string;
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly stickyHeader: boolean;
  readonly mobileColumns: ReadonlySet<string>;
  readonly sort?: TableSort;
  readonly sortableColumns?: ReadonlySet<string>;
  readonly onSort?: (field: string) => void;
  readonly hasActions?: boolean;
  readonly actionsLabel?: string;
}): ReactElement {
  return (
    <thead className={cn(TABLE_HEAD, p.stickyHeader && "sticky top-0 z-10")}>
      <tr>
        {p.columns.map((column, colIdx) => (
          <HeaderCell key={column} {...p} column={column} colIdx={colIdx} />
        ))}
        {p.hasActions ? (
          <th scope="col" className={cn(HEAD_CELL, "w-px whitespace-nowrap")}>
            {p.actionsLabel ?? ""}
          </th>
        ) : null}
      </tr>
    </thead>
  );
}

export function CopyableKeyCell(p: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly children?: ReactElement | undefined;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Icon = p.context.component<UiIconProps>("ui.icon");
  const handleCopy = () => {
    const clip = (globalThis.navigator as { readonly clipboard?: { writeText(v: string): Promise<void> } } | undefined)
      ?.clipboard;
    if (clip) void clip.writeText(p.value);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 1200);
  };
  return (
    <span
      className="inline-flex items-center gap-1 font-mono text-meta text-muted"
      data-copied={copied ? "true" : undefined}
    >
      {p.children ?? <span className="whitespace-nowrap">{p.value}</span>}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("copy-key")}
        title={t("copy-key")}
        data-testid={`copy-key-${p.value}`}
        onClick={handleCopy}
      >
        <Icon name={copied ? "check" : "copy"} size={12} />
      </Button>
    </span>
  );
}
