import { t } from "./messages.ts";
import { CopyableKeyCell, TableHeaderRow } from "./table-cells.tsx";
import { cellVisibility, readConfig, type TableInspectEvent, type TablePresentation } from "./table-config.ts";
import { MobileRecordList, renderBadgeOrText, RowActions, RowSwitch } from "./table-views.tsx";
import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  cn,
  objectHrefForOperation,
  text,
  type JsonValue,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const DESKTOP_MEDIA = "(min-width: 700px)";
const getIsDesktop = () =>
  typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia(DESKTOP_MEDIA).matches;
function subscribeDesktop(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(DESKTOP_MEDIA);
  mql.addEventListener("change", onChange);
  return () => {
    mql.removeEventListener("change", onChange);
  };
}
const useIsDesktop = () => useSyncExternalStore(subscribeDesktop, getIsDesktop, () => true);

interface RowOpts {
  readonly operation?: string;
  readonly idField?: string;
  readonly keyColumn?: string;
  readonly density?: "normal" | "compact";
  readonly presentation: TablePresentation;
  readonly onInspect?: (selection: TableInspectEvent) => void;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
}
const tableOpt = (c: RowOpts): RowOpts => ({
  presentation: c.presentation,
  ...(c.operation ? { operation: c.operation } : {}),
  ...(c.idField ? { idField: c.idField } : {}),
  ...(c.keyColumn ? { keyColumn: c.keyColumn } : {}),
  ...(c.density ? { density: c.density } : {}),
  ...(c.onInspect ? { onInspect: c.onInspect } : {}),
  ...(c.rowControls ? { rowControls: c.rowControls } : {}),
});
const TABLE_SCROLL =
  "table-scroll w-full max-w-full min-w-0 overflow-x-auto overscroll-x-contain rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)]";

interface CellProps extends RowOpts {
  readonly context: UiComponentContext;
  readonly column: string;
  readonly value: unknown;
  readonly isPrimary: boolean;
  readonly singleColumn: boolean;
  readonly row: Record<string, unknown>;
}
function PrimaryCell(
  p: CellProps & { readonly id: string; readonly op: string; readonly label: string },
): ReactElement {
  const href = objectHrefForOperation(p.context.operations, p.op, p.id);
  const link = href ? (
    <a href={href} className="break-words text-ink underline-offset-2 hover:underline">
      {p.label}
    </a>
  ) : (
    <span className="break-words text-ink">{p.label}</span>
  );
  if (!p.onInspect || !p.singleColumn) return link;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const inspect = p.onInspect;
  return (
    <div className="flex items-center justify-between gap-2">
      {link}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0"
        onClick={() => {
          inspect({ row: p.row, column: p.column, value: p.value });
        }}
      >
        {t("details")}
      </Button>
    </div>
  );
}
const primaryId = (p: CellProps): string | undefined => {
  if (!p.isPrimary || !p.operation || !p.idField) return undefined;
  const raw = p.row[p.idField];
  return typeof raw === "string" ? raw : undefined;
};

function renderControlTitleEl(
  context: UiComponentContext,
  label: string,
  controls: UiCollectionRowControls,
): ReactElement {
  if (controls.onOpen) {
    const Button = context.component<UiButtonProps>("ui.button");
    return (
      <Button
        type="button"
        variant="ghost"
        size="content"
        className="justify-start text-left font-semibold text-ink hover:underline"
        onClick={controls.onOpen}
      >
        {label}
      </Button>
    );
  }
  if (controls.href) {
    const Button = context.component<UiButtonProps>("ui.button");
    return (
      <Button
        href={controls.href}
        variant="ghost"
        size="content"
        className="justify-start text-left font-semibold text-ink hover:underline"
      >
        {label}
      </Button>
    );
  }
  return <span className="break-words font-medium text-ink">{label}</span>;
}

function ControlTitle(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly controls: UiCollectionRowControls;
}): ReactElement {
  const { context, label, controls } = p;
  return (
    <div className="flex min-w-0 items-center gap-3">
      {controls.toggle ? <RowSwitch toggle={controls.toggle} /> : null}
      <div className="min-w-0 flex-1">
        {renderControlTitleEl(context, label, controls)}
        {controls.subtitle ? <div className="break-words text-meta text-secondary">{controls.subtitle}</div> : null}
      </div>
    </div>
  );
}

const hasTitleControls = (c?: UiCollectionRowControls): c is UiCollectionRowControls =>
  Boolean(c && (c.toggle || c.onOpen || c.href || c.subtitle));

function InspectCellValue(p: CellProps & { readonly label: string }): ReactElement | string {
  const content = renderBadgeOrText(p.context, p.operation, p.column, p.label, p.presentation);
  if (!p.onInspect || !p.label) return content;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const inspect = p.onInspect;
  return (
    <Button
      type="button"
      variant="ghost"
      size="content"
      className="max-w-full cursor-pointer text-left hover:underline"
      onClick={() => {
        inspect({ row: p.row, column: p.column, value: p.value });
      }}
    >
      {content}
    </Button>
  );
}

function renderCellLink(p: CellProps & { readonly controls?: UiCollectionRowControls | undefined }, label: string) {
  const href = !p.isPrimary && label ? p.controls?.cellLinks?.[p.column] : undefined;
  if (!href) return null;
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button href={href} variant="link" size="content" className="whitespace-nowrap tabular-nums">
      {label}
    </Button>
  );
}

function renderSpecialCell(
  p: CellProps & { readonly controls?: UiCollectionRowControls | undefined },
  label: string,
): ReactElement | null {
  const link = renderCellLink(p, label);
  if (link) return link;
  if (p.keyColumn && p.column === p.keyColumn && label) return <CopyableKeyCell context={p.context} value={label} />;
  return null;
}

function TableCellValue(
  p: CellProps & { readonly controls?: UiCollectionRowControls | undefined },
): ReactElement | string {
  const label = text(p.value);
  if (p.isPrimary && hasTitleControls(p.controls)) {
    return <ControlTitle context={p.context} label={label} controls={p.controls} />;
  }
  const special = renderSpecialCell(p, label);
  if (special) return special;
  const id = primaryId(p);
  if (id && p.operation) return <PrimaryCell {...p} id={id} op={p.operation} label={label} />;
  return <InspectCellValue {...p} label={label} />;
}
interface TableRowProps extends RowOpts {
  readonly context: UiComponentContext;
  readonly row: Record<string, unknown>;
  readonly columns: readonly string[];
  readonly hasActions: boolean;
  readonly controls?: UiCollectionRowControls | undefined;
}
function TableDataRow({ context, row, columns, hasActions, controls, ...opt }: TableRowProps): ReactElement {
  const pad =
    opt.density === "compact" ? "px-2 py-1 align-middle text-ink md:px-3" : "px-2 py-2 align-middle text-ink md:px-3";
  return (
    <tr
      data-testid={controls?.testId}
      className="transition-colors hover:bg-[var(--surface-hover)] focus-within:bg-[var(--surface-hover)]"
    >
      {columns.map((column, colIdx) => (
        <td
          key={column}
          className={cn(
            pad,
            colIdx === 0 ? "min-w-0 break-words" : "whitespace-normal md:whitespace-nowrap",
            cellVisibility(column, colIdx, opt.presentation.mobileColumns),
          )}
        >
          <TableCellValue
            context={context}
            column={column}
            value={row[column]}
            isPrimary={colIdx === 0}
            singleColumn={columns.length === 1}
            row={row}
            controls={controls}
            {...opt}
          />
        </td>
      ))}
      {hasActions ? (
        <td className={cn(pad, "w-px whitespace-nowrap")}>
          {controls?.actions?.length ? <RowActions context={context} actions={controls.actions} /> : null}
        </td>
      ) : null}
    </tr>
  );
}
function headerPropsOf(cfg: ReturnType<typeof readConfig>, hasActions: boolean) {
  return {
    columns: cfg.columns,
    stickyHeader: cfg.stickyHeader,
    mobileColumns: cfg.presentation.mobileColumns,
    hasActions,
    ...(cfg.actionsLabel ? { actionsLabel: cfg.actionsLabel } : {}),
    ...(cfg.operation ? { operation: cfg.operation } : {}),
    ...(cfg.columnLabels ? { columnLabels: cfg.columnLabels } : {}),
    ...(cfg.sort ? { sort: cfg.sort } : {}),
    ...(cfg.sortableColumns ? { sortableColumns: cfg.sortableColumns } : {}),
    ...(cfg.onSort ? { onSort: cfg.onSort } : {}),
  };
}

export default function TableComponent({ context }: UiReactComponentProps): ReactElement {
  const cfg = useMemo(() => readConfig(context), [context]);
  const isDesktop = useIsDesktop();
  if (!cfg.rows.length) return <p className="m-0 text-small text-muted">{cfg.emptyMessage}</p>;
  const opt = tableOpt(cfg);
  if (!isDesktop) return <MobileRecordList context={context} columns={cfg.columns} rows={cfg.rows} {...opt} />;
  const rowControlsList = cfg.rows.map((row) => cfg.rowControls?.(row as Readonly<Record<string, JsonValue>>));
  const hasActions = rowControlsList.some((c) => Boolean(c?.actions?.length));
  return (
    <div
      className={cn("ui-table-wrap flex min-w-0 w-full flex-col gap-2", cfg.compact ? "max-w-[760px]" : "max-w-full")}
    >
      <div className={cn(TABLE_SCROLL, cfg.stickyHeader && "max-h-[65dvh] overflow-y-auto")}>
        <table className="ui-table w-full border-collapse text-left text-small" data-density={cfg.density}>
          <TableHeaderRow context={context} {...headerPropsOf(cfg, hasActions)} />
          <tbody className="divide-y divide-line">
            {cfg.rows.map((row, rowIdx) => (
              <TableDataRow
                key={String(rowIdx)}
                context={context}
                row={row}
                columns={cfg.columns}
                hasActions={hasActions}
                controls={rowControlsList[rowIdx]}
                {...opt}
              />
            ))}
          </tbody>
        </table>
      </div>
      <span className="text-meta text-muted">{t("records", { count: cfg.rows.length })}</span>
    </div>
  );
}
