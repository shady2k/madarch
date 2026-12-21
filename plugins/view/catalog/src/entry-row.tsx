import type { ReactElement } from "react";
import type { UiBadgeProps, UiButtonProps, UiComponentContext, UiIconProps } from "@madarch/contract-ui";
import type { CatalogEntry } from "./model.ts";

const ROW_ON =
  "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[var(--radius-row)] border-b border-[var(--border-subtle)] bg-[var(--surface-active)] px-1.5 py-3 text-left text-ink min-[741px]:px-2.5 min-[741px]:py-2.5";
const ROW_OFF =
  "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[var(--radius-row)] border-b border-[var(--border-subtle)] px-1.5 py-3 text-left hover:bg-[var(--surface-hover)] min-[741px]:px-2.5 min-[741px]:py-2.5";

export function EntryRow({
  context,
  entry,
  selected,
  onSelect,
}: {
  readonly context: UiComponentContext;
  readonly entry: CatalogEntry;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      variant="ghost"
      size="content"
      {...(selected ? { "aria-current": "true" as const } : {})}
      onClick={onSelect}
      className={selected ? ROW_ON : ROW_OFF}
    >
      <span className="min-w-0">
        <span className="block text-[var(--fs-body)] font-medium text-ink">{entry.label}</span>
        <span className="block text-[var(--fs-small)] font-normal text-secondary [overflow-wrap:anywhere]">
          {entry.about}
        </span>
      </span>
      {entry.count !== undefined ? (
        <Badge variant="outline" className="tabular-nums">
          {String(entry.count)}
        </Badge>
      ) : null}
    </Button>
  );
}

export function AreaChevron({ context, open }: { readonly context: UiComponentContext; readonly open: boolean }) {
  const Icon = context.component<UiIconProps>("ui.icon");
  return <Icon name={open ? "chevron-down" : "chevron-right"} size={14} className="shrink-0 text-secondary" />;
}
