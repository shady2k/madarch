import { recordTitle } from "@madarch/contract-i18n";
import { Fragment, useId, type MouseEvent, type ReactElement, type ReactNode } from "react";
import {
  cn,
  objectHrefForOperation,
  text,
  type JsonValue,
  type UiBadgeProps,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiComponentContext,
  type UiInlineContentProps,
  type UiRowAction,
  type UiRowToggle,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { CopyableKeyCell } from "./table-cells.tsx";
import {
  badgeVariant,
  displayValue,
  formatCellValue,
  headerLabel,
  isLabelListColumn,
  recordId,
  type TableInspectEvent,
  type TablePresentation,
  type TableRow,
  type TableRowActions,
} from "./table-config.ts";

export function renderInlineText(context: UiComponentContext, value: ReactNode): ReactNode {
  if (typeof value !== "string" || !context.hasReactComponent?.("ui.inline-content")) return value;
  const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
  return <InlineContent source={value} className="[font-size:inherit] [line-height:inherit] [color:inherit]" />;
}

export function RecordOpenButton(p: {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly label: string;
  readonly className: string;
  readonly onOpen: NonNullable<TableRowActions["onOpen"]>;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="link"
      underline="hover"
      size="content"
      className={p.className}
      onClick={() => {
        p.onOpen(p.id);
      }}
    >
      {renderInlineText(p.context, p.label || p.id)}
    </Button>
  );
}

export function RowSwitch({
  context,
  toggle,
}: {
  readonly context: UiComponentContext;
  readonly toggle: UiRowToggle;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      variant="ghost"
      size="content"
      type="button"
      role="switch"
      aria-checked={toggle.checked}
      aria-label={toggle.label}
      disabled={toggle.disabled ?? false}
      onClick={(e) => {
        (e as MouseEvent<HTMLButtonElement>).stopPropagation();
        toggle.onChange(!toggle.checked);
      }}
      className={cn(
        "relative inline-flex h-5! w-9 shrink-0 cursor-pointer items-center rounded-full! border transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-50",
        toggle.checked ? "border-action-bg bg-action-bg" : "border-[var(--border-strong)] bg-[var(--surface-subtle)]",
      )}
    >
      <span
        className={cn(
          "pointer-events-none inline-block h-3.5 w-3.5 rounded-full shadow transition-transform",
          toggle.checked ? "translate-x-4 bg-action-ink" : "translate-x-0.5 bg-[var(--text-secondary)]",
        )}
      />
    </Button>
  );
}

function actionA11yProps(action: UiRowAction, reasonId: string, hasReason: boolean) {
  return {
    ...(action.disabled !== undefined ? { disabled: action.disabled } : {}),
    ...(action.ariaLabel ? { "aria-label": action.ariaLabel } : {}),
    ...(hasReason ? { "aria-describedby": reasonId } : action.title ? { title: action.title } : {}),
  };
}

function rowActionTarget(action: UiRowAction) {
  const handler = action.onClick;
  return handler
    ? {
        type: "button" as const,
        onClick: (e: unknown) => {
          const target = (e as { currentTarget?: HTMLElement | null } | null | undefined)?.currentTarget ?? null;
          handler(target);
        },
      }
    : { href: action.href };
}

function RowActionItem({
  context,
  action,
}: {
  readonly context: UiComponentContext;
  readonly action: UiRowAction;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const reasonId = useId();
  const reason = action.disabled && action.title ? action.title : undefined;
  const targetProps = rowActionTarget(action);
  return (
    <div className="inline-flex flex-col items-start gap-0.5">
      <Button
        {...targetProps}
        variant={action.variant ?? "outline"}
        size="sm"
        {...actionA11yProps(action, reasonId, Boolean(reason))}
        className="shrink-0 whitespace-nowrap"
      >
        {action.label}
      </Button>
      {reason ? (
        <span
          id={reasonId}
          tabIndex={0}
          className="rounded-[var(--radius-pill)] text-meta text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          {reason}
        </span>
      ) : null}
    </div>
  );
}

export function RowActions({
  context,
  actions,
}: {
  readonly context: UiComponentContext;
  readonly actions: readonly UiRowAction[];
}): ReactElement | null {
  if (!actions.length) return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      {actions.map((action) => (
        <RowActionItem key={action.id} context={context} action={action} />
      ))}
    </div>
  );
}

export function renderBadgeOrText(
  context: UiComponentContext,
  operation: string | undefined,
  column: string,
  label: string,
  presentation: TablePresentation,
): ReactElement | string {
  if (label && presentation.badgeColumns.has(column.toLowerCase())) {
    const Badge = context.component<UiBadgeProps>("ui.badge");
    const variant = badgeVariant(label, presentation.statusVariants);
    const value = displayValue(context, operation, column, label);
    const glyph = variant === "attention" ? "!" : variant === "code" ? "✓" : variant === "key" ? "◐" : "?";
    return (
      <Badge variant={variant} status wrap>
        {presentation.statusIcons ? (
          <>
            <span aria-hidden="true" className="shrink-0">
              {glyph}
            </span>
            <span className={presentation.showStatusLabels ? "ml-1" : "sr-only"}>{value}</span>
          </>
        ) : (
          value
        )}
      </Badge>
    );
  }
  return displayValue(context, operation, column, label);
}

interface MobileListProps extends TableRowActions {
  readonly context: UiComponentContext;
  readonly columns: readonly string[];
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly rows: readonly TableRow[];
  readonly summary?: boolean;
  readonly operation?: string;
  readonly idField?: string;
  readonly keyColumn?: string;
  readonly presentation: TablePresentation;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
}
type MobileRowProps = Omit<MobileListProps, "rows"> & { readonly row: TableRow };
const rowKey = (row: TableRow, idField: string | undefined, idx: number): string => {
  const id = row[idField ?? "id"];
  return typeof id === "string" && id ? id : String(idx);
};
const rowLabel = (row: TableRow, primary: string, id: JsonValue | undefined) =>
  recordTitle("ui.table", text(row[primary]), id);
const mobileTitleCls = "min-w-0 flex-1 break-words text-body !font-semibold leading-[1.3] !text-ink";

function mobileTitleHref(
  p: MobileRowProps,
  id: string | undefined,
  controls?: UiCollectionRowControls,
): string | undefined {
  if (controls?.href) return controls.href;
  return id && p.operation ? objectHrefForOperation(p.context.operations, p.operation, id) : undefined;
}

function MobileTitleLink(p: {
  readonly context: UiComponentContext;
  readonly href: string | undefined;
  readonly title: string;
}): ReactElement {
  const label = renderInlineText(p.context, p.title);
  if (!p.href) return <span className={mobileTitleCls}>{label}</span>;
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button
      href={p.href}
      variant="ghost"
      size="content"
      className={`${mobileTitleCls} justify-start text-left hover:underline`}
    >
      {label}
    </Button>
  );
}

function MobileTitle(
  p: MobileRowProps & { readonly primary: string; readonly controls?: UiCollectionRowControls | undefined },
): ReactElement {
  const id = p.onOpen || p.operation ? recordId(p.row, p.idField) : undefined;
  const title = rowLabel(p.row, p.primary, id);
  const Button = p.context.component<UiButtonProps>("ui.button");
  if (p.controls?.onOpen) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="content"
        className={`${mobileTitleCls} justify-start text-left`}
        onClick={p.controls.onOpen}
      >
        {renderInlineText(p.context, title)}
      </Button>
    );
  }
  if (id && p.onOpen) {
    return (
      <RecordOpenButton
        context={p.context}
        id={id}
        label={title}
        className={`${mobileTitleCls} whitespace-normal text-left`}
        onOpen={p.onOpen}
      />
    );
  }
  return <MobileTitleLink context={p.context} href={mobileTitleHref(p, id, p.controls)} title={title} />;
}
function MobileMetaCell(p: MobileRowProps & { readonly column: string }): ReactElement | null {
  const raw = formatCellValue(
    p.row[p.column],
    isLabelListColumn(p.context, p.operation, p.column, p.presentation.labelListFields),
  );
  if (!raw || raw === "—") return null;
  const badgeOrText = renderBadgeOrText(p.context, p.operation, p.column, raw, p.presentation);
  const content =
    typeof badgeOrText === "string" ? (
      <span className="min-w-0 break-words text-meta text-muted">{badgeOrText}</span>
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
  readonly row: TableRow;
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
function MobileRowTop(
  p: MobileRowProps & {
    readonly primary: string;
    readonly showInspect: boolean;
    readonly statusColumn?: string | undefined;
    readonly controls?: UiCollectionRowControls | undefined;
  },
): ReactElement {
  return (
    <div className={cn("flex min-w-0 justify-between gap-3", p.statusColumn ? "items-start" : "items-center")}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {p.controls?.toggle ? <RowSwitch context={p.context} toggle={p.controls.toggle} /> : null}
        <MobileTitle {...p} primary={p.primary} controls={p.controls} />
      </div>
      {p.statusColumn ? (
        <div className="shrink-0">
          <MobileMetaCell {...p} column={p.statusColumn} />
        </div>
      ) : null}
      {p.showInspect ? <MobileInspectBtn {...p} column={p.primary} /> : null}
    </div>
  );
}

function MobileRowMeta(p: MobileRowProps & { readonly secondary: readonly string[] }): ReactElement | null {
  if (!p.secondary.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {p.secondary.map((col) => (
        <MobileMetaCell key={col} {...p} column={col} />
      ))}
    </div>
  );
}

function MobileSubtitle({
  context,
  text,
}: {
  readonly context: UiComponentContext;
  readonly text?: UiCollectionRowControls["subtitle"];
}): ReactElement | null {
  return text ? <p className="m-0 break-words text-meta text-secondary">{renderInlineText(context, text)}</p> : null;
}

const mobilePrimary = (p: MobileRowProps): string => p.presentation.titleField ?? p.columns[0] ?? p.idField ?? "id";

function MobileRowHeader(p: MobileRowProps & { readonly header: readonly string[] }): ReactElement | null {
  if (!p.header.length) return null;
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      {p.header.map((col) => (
        <MobileMetaCell key={col} {...p} column={col} />
      ))}
    </div>
  );
}

function MobileRowLabeledMeta(p: MobileRowProps & { readonly cols: readonly string[] }): ReactElement | null {
  const entries = p.cols
    .map((col) => {
      const value = formatCellValue(
        p.row[col],
        isLabelListColumn(p.context, p.operation, col, p.presentation.labelListFields),
      ).trim();
      if (!value) return undefined;
      return { col, label: headerLabel(p.context, p.operation, col, p.columnLabels), value };
    })
    .filter((entry): entry is { col: string; label: string; value: string } => entry !== undefined);
  if (!entries.length) return null;
  return (
    <dl className="m-0 flex min-w-0 flex-col gap-1" data-testid="mobile-record-fields">
      {entries.map((entry) => (
        <div key={entry.col} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-meta">
          <dt className="shrink-0 text-muted">{`${entry.label}:`}</dt>
          <dd className="m-0 min-w-0 break-words text-secondary">{entry.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function MobileRowJoinedMeta(p: MobileRowProps & { readonly cols: readonly string[] }): ReactElement | null {
  const parts = p.cols
    .map((col) =>
      formatCellValue(
        p.row[col],
        isLabelListColumn(p.context, p.operation, col, p.presentation.labelListFields),
      ).trim(),
    )
    .filter((value) => value.length > 0 && value !== "—");
  if (!parts.length) return null;
  return <p className="m-0 break-words text-meta text-secondary">{parts.join(" · ")}</p>;
}

function MobileRowFooter(p: MobileRowProps & { readonly footer: readonly string[] }): ReactElement | null {
  if (!p.footer.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-meta text-muted">
      {p.footer.map((col) => (
        <MobileMetaCell key={col} {...p} column={col} />
      ))}
    </div>
  );
}

function splitMobileColumns(p: MobileRowProps, secondary: readonly string[]) {
  const headerSet = p.presentation.mobileHeaderColumns;
  const footerSet = p.presentation.mobileFooterColumns;
  if (!headerSet?.size && !footerSet?.size) return undefined;
  const inHeader = (col: string) => Boolean(headerSet?.has(col.toLowerCase()));
  const inFooter = (col: string) => Boolean(footerSet?.has(col.toLowerCase()));
  return {
    header: secondary.filter(inHeader),
    footer: secondary.filter(inFooter),
    middle: secondary.filter((col) => !inHeader(col) && !inFooter(col)),
  };
}

function mobileSecondaryColumns(p: MobileRowProps, primary: string): string[] {
  const remaining = p.columns.filter((column) => column !== primary);
  return p.presentation.mobileColumns.size
    ? remaining.filter((column) => p.presentation.mobileColumns.has(column.toLowerCase()))
    : remaining.filter(
        (column, index) =>
          index < 3 ||
          isLabelListColumn(p.context, p.operation, column, p.presentation.labelListFields) ||
          isDateTimeColumnValue(p.row[column]),
      );
}

function MobileBodyKeyFooter(p: MobileRowProps & { readonly keyCol: string; readonly rest: readonly string[] }) {
  const rawKey = text(p.row[p.keyCol]);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
      {rawKey ? <CopyableKeyCell context={p.context} value={rawKey} label={rawKey} /> : null}
      {p.rest.map((col) => (
        <MobileMetaCell key={col} {...p} column={col} />
      ))}
    </div>
  );
}

function isDateTimeColumnValue(value: JsonValue | undefined): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value);
}

function isDateColumnValue(value: JsonValue | undefined): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?/.test(value);
}

type MobileContentProps = MobileRowProps & {
  readonly primary: string;
  readonly secondary: readonly string[];
  readonly showInspect: boolean;
  readonly controls?: UiCollectionRowControls | undefined;
};

function splitDefaultRows(p: MobileContentProps) {
  const statusColumn = p.secondary.find(
    (col) => p.presentation.badgeColumns.has(col.toLowerCase()) && text(p.row[col]) && text(p.row[col]) !== "—",
  );
  const withoutStatus = statusColumn ? p.secondary.filter((col) => col !== statusColumn) : p.secondary;
  const keyCol = p.keyColumn && withoutStatus.includes(p.keyColumn) ? p.keyColumn : undefined;
  if (!keyCol) return { statusColumn, keyCol, middleCols: withoutStatus, footerCols: [] as string[] };
  const others = withoutStatus.filter((col) => col !== keyCol);
  const datetimeCols = others.filter((col) => isDateTimeColumnValue(p.row[col]));
  const footerCols = datetimeCols.length ? datetimeCols : others.filter((col) => isDateColumnValue(p.row[col]));
  return { statusColumn, keyCol, middleCols: others.filter((col) => !footerCols.includes(col)), footerCols };
}

function MobileDefaultLayout(p: MobileContentProps): ReactElement {
  const subtitle = p.controls?.subtitle;
  const { statusColumn, keyCol, middleCols, footerCols } = splitDefaultRows(p);
  return (
    <>
      <MobileRowTop {...p} statusColumn={statusColumn} />
      <MobileSubtitle context={p.context} {...(subtitle ? { text: subtitle } : {})} />
      {p.presentation.mobileLabeledRows ? (
        <MobileRowLabeledMeta {...p} cols={middleCols} />
      ) : (
        <MobileRowMeta {...p} secondary={middleCols} />
      )}
      {keyCol ? <MobileBodyKeyFooter {...p} keyCol={keyCol} rest={footerCols} /> : null}
    </>
  );
}

function MobileBodyContent(p: MobileContentProps): ReactElement {
  const split = splitMobileColumns(p, p.secondary);
  if (!split) return <MobileDefaultLayout {...p} />;
  const subtitle = p.controls?.subtitle;
  return (
    <>
      <MobileRowHeader {...p} header={split.header} />
      <MobileRowTop {...p} />
      <MobileSubtitle context={p.context} {...(subtitle ? { text: subtitle } : {})} />
      {p.presentation.mobileLabeledRows ? (
        <MobileRowLabeledMeta {...p} cols={split.middle} />
      ) : (
        <MobileRowJoinedMeta {...p} cols={split.middle} />
      )}
      <MobileRowFooter {...p} footer={split.footer} />
    </>
  );
}

function SummaryRowContent(p: MobileContentProps): ReactElement {
  const subtitle = p.controls?.subtitle;
  return (
    <>
      <div className="col-span-2 min-w-0 lg:col-span-1">
        <MobileRowTop {...p} showInspect={false} controls={p.controls} />
        <MobileSubtitle context={p.context} {...(subtitle ? { text: subtitle } : {})} />
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1 lg:grid lg:grid-cols-[minmax(0,10rem)_minmax(0,9.5rem)] lg:items-center lg:justify-items-start lg:gap-3">
        {p.secondary.map((column) => (
          <MobileMetaCell key={column} {...p} column={column} />
        ))}
      </div>
      <RowActions context={p.context} actions={p.controls?.actions ?? []} />
    </>
  );
}

function MobileRowBody(p: MobileRowProps & { readonly controls?: UiCollectionRowControls | undefined }): ReactElement {
  const primary = mobilePrimary(p);
  const secondary = mobileSecondaryColumns(p, primary);
  const actions = p.controls?.actions ?? [];
  if (p.summary) return <SummaryRowContent {...p} primary={primary} secondary={secondary} showInspect={false} />;
  return (
    <>
      <MobileBodyContent
        {...p}
        primary={primary}
        secondary={secondary}
        showInspect={!secondary.length && !actions.length}
      />
      <RowActions context={p.context} actions={actions} />
    </>
  );
}

export const rowHighlight = "transition-colors hover:bg-[var(--surface-hover)] focus-within:bg-[var(--surface-hover)]";

export function collectionRowClick(controls: UiCollectionRowControls | undefined) {
  if (!controls?.activateOnRowClick || !controls.href) return undefined;
  return (event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || [event.altKey, event.ctrlKey, event.metaKey, event.shiftKey].some(Boolean)) return;
    if (event.target instanceof Element && event.target.closest("a, button, input, select, textarea, summary")) return;
    if (event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false) return;
    Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]"))
      .find((link) => link.getAttribute("href") === controls.href)
      ?.click();
  };
}

function MobileRecordRow(p: MobileRowProps): ReactElement {
  const controls = p.rowControls?.(p.row as Readonly<Record<string, JsonValue>>);
  const onClick = collectionRowClick(controls);
  return (
    <div
      className={cn(
        "min-w-0 gap-1.5",
        rowHighlight,
        onClick && "cursor-pointer",
        p.summary
          ? "grid grid-cols-[minmax(0,1fr)_fit-content(8rem)] items-center gap-x-3 border-b border-line px-1 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,20.25rem)_5.75rem] lg:px-2"
          : "flex flex-col rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3",
      )}
      data-testid={controls?.testId ?? "mobile-record-row"}
      onClick={onClick}
    >
      <MobileRowBody {...p} controls={controls} />
    </div>
  );
}
export function MobileRecordList({
  rows,
  separators,
  ...rest
}: MobileListProps & { readonly separators: readonly JsonValue[] }): ReactElement {
  return (
    <div
      className={cn("flex min-w-0 w-full flex-col", !rest.summary && "gap-2")}
      data-testid={rest.summary ? "record-summary-list" : "mobile-record-list"}
    >
      {rows.map((row, idx) => {
        const separator = separators[idx];
        return (
          <Fragment key={rowKey(row, rest.idField, idx)}>
            {typeof separator === "string" ? (
              <h2 className="m-0 px-1 py-2 text-small font-semibold text-secondary" data-testid="collection-day">
                {separator}
              </h2>
            ) : null}
            <MobileRecordRow {...rest} row={row} />
          </Fragment>
        );
      })}
    </div>
  );
}
