import { recordTitle } from "@madarch/contract-i18n";
import { Fragment, useId, type MouseEvent, type ReactElement } from "react";
import {
  cn,
  objectHrefForOperation,
  text,
  type JsonValue,
  type UiBadgeProps,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiComponentContext,
  type UiRowAction,
  type UiRowToggle,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  badgeVariant,
  displayValue,
  headerLabel,
  recordId,
  type TableInspectEvent,
  type TablePresentation,
  type TableRowActions,
} from "./table-config.ts";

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
      size="content"
      className={p.className}
      onClick={() => {
        p.onOpen(p.id);
      }}
    >
      {p.label || p.id}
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
      <Badge variant={variant} status>
        {presentation.statusIcons ? (
          <>
            <span aria-hidden="true">{glyph}</span>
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
  readonly rows: readonly Record<string, unknown>[];
  readonly operation?: string;
  readonly idField?: string;
  readonly presentation: TablePresentation;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
}
type MobileRowProps = Omit<MobileListProps, "rows"> & { readonly row: Record<string, unknown> };
const rowKey = (row: Record<string, unknown>, idField: string | undefined, idx: number): string => {
  const id = row[idField ?? "id"];
  return typeof id === "string" && id ? id : String(idx);
};
const rowLabel = (row: Record<string, unknown>, primary: string, id: unknown) =>
  recordTitle("ui.table", text(row[primary]), id);
const mobileTitleCls =
  "min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-body font-medium leading-[1.3] text-ink";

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
  if (!p.href) return <span className={mobileTitleCls}>{p.title}</span>;
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button
      href={p.href}
      variant="ghost"
      size="content"
      className={`${mobileTitleCls} justify-start text-left hover:underline`}
    >
      {p.title}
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
        {title}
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
  const raw = text(p.row[p.column]);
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
function MobileRowTop(
  p: MobileRowProps & {
    readonly primary: string;
    readonly showInspect: boolean;
    readonly badges?: readonly string[];
    readonly controls?: UiCollectionRowControls | undefined;
  },
): ReactElement {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {p.controls?.toggle ? <RowSwitch context={p.context} toggle={p.controls.toggle} /> : null}
        <MobileTitle {...p} primary={p.primary} controls={p.controls} />
      </div>
      {p.badges?.length ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {p.badges.map((col) => (
            <MobileMetaCell key={col} {...p} column={col} />
          ))}
        </div>
      ) : null}
      {p.showInspect ? <MobileInspectBtn {...p} column={p.primary} /> : null}
    </div>
  );
}

function MobileLabeledRow(p: MobileRowProps & { readonly column: string }): ReactElement | null {
  const raw = text(p.row[p.column]);
  if (!raw) return null;
  const label = headerLabel(p.context, p.operation, p.column, p.columnLabels);
  const badgeOrText = renderBadgeOrText(p.context, p.operation, p.column, raw, p.presentation);
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-meta">
      <dt className="shrink-0 text-muted">{`${label}:`}</dt>
      <dd className="m-0 min-w-0 break-words text-secondary">{badgeOrText}</dd>
    </div>
  );
}

function MobileRowMeta(p: MobileRowProps & { readonly secondary: readonly string[] }): ReactElement | null {
  if (!p.secondary.length) return null;
  if (p.presentation.mobileLabeledRows) {
    return (
      <dl className="m-0 flex min-w-0 flex-col gap-1" data-testid="mobile-record-fields">
        {p.secondary.map((col) => (
          <MobileLabeledRow key={col} {...p} column={col} />
        ))}
      </dl>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {p.secondary.map((col) => (
        <MobileMetaCell key={col} {...p} column={col} />
      ))}
    </div>
  );
}

function MobileSubtitle({ text }: { readonly text?: string }): ReactElement | null {
  return text ? <p className="m-0 break-words text-meta text-secondary">{text}</p> : null;
}

const mobilePrimary = (p: MobileRowProps): string => p.presentation.titleField ?? p.columns[0] ?? p.idField ?? "id";

function splitMobileColumns(p: MobileRowProps, secondary: readonly string[]) {
  if (!p.presentation.mobileLabeledRows) return { badges: [] as readonly string[], meta: secondary };
  const isBadge = (column: string) => p.presentation.badgeColumns.has(column.toLowerCase());
  return {
    badges: secondary.filter(isBadge),
    meta: secondary.filter((column) => !isBadge(column)),
  };
}

function MobileRowBody(p: MobileRowProps & { readonly controls?: UiCollectionRowControls | undefined }): ReactElement {
  const primary = mobilePrimary(p);
  const remaining = p.columns.filter((column) => column !== primary);
  const secondary = p.presentation.mobileColumns.size
    ? remaining.filter((column) => p.presentation.mobileColumns.has(column.toLowerCase()))
    : remaining.slice(0, 3);
  const { badges, meta } = splitMobileColumns(p, secondary);
  const actions = p.controls?.actions ?? [];
  const subtitle = p.controls?.subtitle;
  return (
    <>
      <MobileRowTop
        {...p}
        primary={primary}
        showInspect={!secondary.length && !actions.length}
        badges={badges}
        controls={p.controls}
      />
      <MobileSubtitle {...(subtitle ? { text: subtitle } : {})} />
      <MobileRowMeta {...p} secondary={meta} />
      <RowActions context={p.context} actions={actions} />
    </>
  );
}

function MobileRecordRow(p: MobileRowProps): ReactElement {
  const controls = p.rowControls?.(p.row as Readonly<Record<string, JsonValue>>);
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 px-1 py-2.5 transition-colors hover:bg-[var(--surface-hover)] focus-within:bg-[var(--surface-hover)]"
      data-testid={controls?.testId ?? "mobile-record-row"}
    >
      <MobileRowBody {...p} controls={controls} />
    </div>
  );
}
export function MobileRecordList({
  rows,
  separators,
  ...rest
}: MobileListProps & { readonly separators: readonly unknown[] }): ReactElement {
  return (
    <div
      className="flex min-w-0 w-full flex-col divide-y divide-line border-y border-line"
      data-testid="mobile-record-list"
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
