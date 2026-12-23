import type { ReactElement } from "react";
import {
  cn,
  objectHrefForOperation,
  text,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  badgeVariant,
  cellVisibility,
  displayValue,
  headerLabel,
  type TableInspectEvent,
  type TablePresentation,
} from "./table-config.ts";

const TABLE_HEAD = "border-b border-line bg-[var(--surface-subtle)] text-meta uppercase tracking-wide text-muted";
const HEAD_CELL = "px-2 py-2 font-medium md:px-3";

export function renderBadgeOrText(
  context: UiComponentContext,
  operation: string | undefined,
  column: string,
  label: string,
  presentation: TablePresentation,
): ReactElement | string {
  if (label && presentation.badgeColumns.has(column.toLowerCase())) {
    const Badge = context.component<UiBadgeProps>("ui.badge");
    return (
      <Badge variant={badgeVariant(label, presentation.statusVariants)} status>
        {displayValue(context, operation, label)}
      </Badge>
    );
  }
  return label;
}

export function TableHeaderRow(p: {
  readonly context: UiComponentContext;
  readonly columns: readonly string[];
  readonly operation?: string;
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly stickyHeader: boolean;
  readonly mobileColumns: ReadonlySet<string>;
}): ReactElement {
  return (
    <thead className={cn(TABLE_HEAD, p.stickyHeader && "sticky top-0 z-10")}>
      <tr>
        {p.columns.map((column, colIdx) => (
          <th key={column} scope="col" className={cn(HEAD_CELL, cellVisibility(column, colIdx, p.mobileColumns))}>
            {headerLabel(p.context, p.operation, column, p.columnLabels)}
          </th>
        ))}
      </tr>
    </thead>
  );
}
interface MobileListProps {
  readonly context: UiComponentContext;
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly operation?: string;
  readonly idField?: string;
  readonly presentation: TablePresentation;
  readonly onInspect?: (selection: TableInspectEvent) => void;
}
type MobileRowProps = Omit<MobileListProps, "rows"> & { readonly row: Record<string, unknown> };
const rowKey = (row: Record<string, unknown>, idField: string | undefined, idx: number): string => {
  const id = row[idField ?? "id"];
  return typeof id === "string" && id ? id : String(idx);
};
const rowLabel = (row: Record<string, unknown>, primary: string, id: unknown) => text(row[primary] ?? id);
const linkId = (row: Record<string, unknown>, op?: string, idField?: string): string | undefined => {
  const id = op && idField ? row[idField] : undefined;
  return typeof id === "string" && id ? id : undefined;
};
function MobileTitle(p: MobileRowProps & { readonly primary: string }): ReactElement {
  const id = linkId(p.row, p.operation, p.idField);
  const title = rowLabel(p.row, p.primary, id);
  const cls = "min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-body font-medium leading-[1.3] text-ink";
  const href = id && p.operation ? objectHrefForOperation(p.context.operations, p.operation, id) : undefined;
  return href ? (
    <a href={href} className={`${cls} no-underline hover:underline`}>
      {title}
    </a>
  ) : (
    <span className={cls}>{title}</span>
  );
}
function MobileMetaCell(p: MobileRowProps & { readonly column: string }): ReactElement | null {
  const raw = text(p.row[p.column]);
  if (!raw || raw === "—") return null;
  const badgeOrText = renderBadgeOrText(p.context, p.operation, p.column, raw, p.presentation);
  const content =
    typeof badgeOrText === "string" ? (
      <span className="min-w-0 break-words text-meta text-muted">
        {displayValue(p.context, p.operation, badgeOrText)}
      </span>
    ) : (
      badgeOrText
    );
  if (!p.onInspect) return content;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const inspect = p.onInspect;
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      className="max-w-full"
      onClick={() => {
        inspect({ row: p.row, column: p.column, value: p.row[p.column] });
      }}
    >
      {content}
    </Button>
  );
}
function MobileInspectBtn(p: {
  readonly context: UiComponentContext;
  readonly row: Record<string, unknown>;
  readonly column: string;
  readonly onInspect?: (selection: TableInspectEvent) => void;
}): ReactElement | null {
  const inspect = p.onInspect;
  if (!inspect) return null;
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="shrink-0"
      onClick={() => {
        inspect({ row: p.row, column: p.column, value: p.row[p.column] });
      }}
    >
      {t("details")}
    </Button>
  );
}
function MobileRecordRow(p: MobileRowProps): ReactElement {
  const primary = p.presentation.titleField ?? p.columns[0] ?? p.idField ?? "id";
  const secondary = p.columns.slice(1, 4);
  return (
    <div className="flex min-w-0 flex-col gap-1 py-2" data-testid="mobile-record-row">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <MobileTitle {...p} primary={primary} />
        {secondary.length === 0 ? <MobileInspectBtn {...p} column={primary} /> : null}
      </div>
      {secondary.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {secondary.map((col) => (
            <MobileMetaCell key={col} {...p} column={col} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
export function MobileRecordList({ rows, ...rest }: MobileListProps): ReactElement {
  return (
    <div
      className="flex min-w-0 w-full flex-col divide-y divide-line border-y border-line"
      data-testid="mobile-record-list"
    >
      {rows.map((row, idx) => (
        <MobileRecordRow key={rowKey(row, rest.idField, idx)} {...rest} row={row} />
      ))}
    </div>
  );
}
