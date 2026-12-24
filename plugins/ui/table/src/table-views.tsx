import type { ReactElement } from "react";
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
import { badgeVariant, displayValue, type TableInspectEvent, type TablePresentation } from "./table-config.ts";

export function RowSwitch({ toggle }: { readonly toggle: UiRowToggle }): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={toggle.checked}
      aria-label={toggle.label}
      disabled={toggle.disabled}
      onClick={(e) => {
        e.stopPropagation();
        toggle.onChange(!toggle.checked);
      }}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50",
        toggle.checked ? "border-[var(--accent)] bg-[var(--accent)]" : "border-line bg-[var(--surface-subtle)]",
      )}
    >
      <span
        className={cn(
          "pointer-events-none inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform",
          toggle.checked ? "translate-x-4" : "translate-x-0.5",
        )}
      />
    </button>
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
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      {actions.map((action) => (
        <Button
          key={action.id}
          type="button"
          variant={action.variant ?? "outline"}
          size="sm"
          {...(action.disabled !== undefined ? { disabled: action.disabled } : {})}
          {...(action.ariaLabel ? { "aria-label": action.ariaLabel } : {})}
          {...(action.title ? { title: action.title } : {})}
          className="shrink-0 whitespace-nowrap"
          onClick={(e: unknown) => {
            const target = (e as { currentTarget?: HTMLElement | null } | null | undefined)?.currentTarget ?? null;
            action.onClick(target);
          }}
        >
          {action.label}
        </Button>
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
    return (
      <Badge variant={badgeVariant(label, presentation.statusVariants)} status>
        {displayValue(context, operation, label)}
      </Badge>
    );
  }
  return label;
}

interface MobileListProps {
  readonly context: UiComponentContext;
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly operation?: string;
  readonly idField?: string;
  readonly presentation: TablePresentation;
  readonly onInspect?: (selection: TableInspectEvent) => void;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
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
function MobileTitle(
  p: MobileRowProps & { readonly primary: string; readonly controls?: UiCollectionRowControls | undefined },
): ReactElement {
  const id = linkId(p.row, p.operation, p.idField);
  const title = rowLabel(p.row, p.primary, id);
  const cls = "min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-body font-medium leading-[1.3] text-ink";
  if (p.controls?.onOpen) {
    const Button = p.context.component<UiButtonProps>("ui.button");
    const onOpen = p.controls.onOpen;
    return (
      <Button
        type="button"
        variant="ghost"
        size="content"
        className={`${cls} justify-start text-left`}
        onClick={onOpen}
      >
        {title}
      </Button>
    );
  }
  const href =
    p.controls?.href ?? (id && p.operation ? objectHrefForOperation(p.context.operations, p.operation, id) : undefined);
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
function MobileRowTop(
  p: MobileRowProps & {
    readonly primary: string;
    readonly showInspect: boolean;
    readonly controls?: UiCollectionRowControls | undefined;
  },
): ReactElement {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {p.controls?.toggle ? <RowSwitch toggle={p.controls.toggle} /> : null}
        <MobileTitle {...p} primary={p.primary} controls={p.controls} />
      </div>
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

function MobileSubtitle({ text }: { readonly text?: string }): ReactElement | null {
  return text ? <p className="m-0 break-words text-meta text-secondary">{text}</p> : null;
}

const mobilePrimary = (p: MobileRowProps): string => p.presentation.titleField ?? p.columns[0] ?? p.idField ?? "id";

function MobileRowBody(p: MobileRowProps & { readonly controls?: UiCollectionRowControls | undefined }): ReactElement {
  const secondary = p.columns.slice(1, 4);
  const actions = p.controls?.actions ?? [];
  const subtitle = p.controls?.subtitle;
  return (
    <>
      <MobileRowTop
        {...p}
        primary={mobilePrimary(p)}
        showInspect={!secondary.length && !actions.length}
        controls={p.controls}
      />
      <MobileSubtitle {...(subtitle ? { text: subtitle } : {})} />
      <MobileRowMeta {...p} secondary={secondary} />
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
