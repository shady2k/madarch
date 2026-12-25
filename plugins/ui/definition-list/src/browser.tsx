import { createElement, type ReactElement, type ReactNode } from "react";
import { cn, type UiHtmlProps, type UiReactComponentProps } from "@madarch/contract-ui";

interface DefinitionListItem {
  readonly id: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly mono?: boolean;
}

interface DefinitionListProps extends UiHtmlProps {
  readonly items: readonly DefinitionListItem[];
  readonly variant?: "default" | "compact" | "rows";
}

function renderTableItem(item: DefinitionListItem): ReactElement {
  return (
    <div key={item.id} className="grid min-w-0 grid-cols-[1fr_1fr] items-start gap-x-3 border-t border-line py-2">
      <dt className="text-small text-secondary">{item.label}</dt>
      <dd
        className={
          item.mono
            ? "m-0 whitespace-pre-line break-all font-mono text-code text-ink"
            : "m-0 whitespace-pre-line break-words [overflow-wrap:anywhere] text-small text-ink"
        }
      >
        {item.value}
      </dd>
    </div>
  );
}

function renderItem(item: DefinitionListItem, variant: "default" | "compact" | "rows"): ReactElement {
  if (variant === "rows") return renderTableItem(item);
  if (variant === "compact") {
    return (
      <div key={item.id} className="flex min-w-0 items-baseline gap-1.5">
        <dt className="shrink-0 text-muted">{item.label}:</dt>
        <dd className={item.mono ? "m-0 break-all font-mono text-ink" : "m-0 break-words text-ink"}>{item.value}</dd>
      </div>
    );
  }
  return (
    <div key={item.id} className="min-w-0 border-b border-[var(--border-subtle)] py-1.5">
      <dt className="text-small text-secondary">{item.label}</dt>
      <dd
        className={
          item.mono
            ? "m-0 break-all font-mono text-code text-ink"
            : "m-0 break-words [overflow-wrap:anywhere] text-body text-ink"
        }
      >
        {item.value}
      </dd>
    </div>
  );
}

export default function DefinitionList({ props }: UiReactComponentProps<DefinitionListProps>): ReactElement {
  const { items, variant = "default", className, ...rest } = props ?? { items: [] };
  const base =
    variant === "compact"
      ? "ui-definition-list m-0 flex flex-wrap items-baseline gap-x-5 gap-y-1.5 rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] px-3 py-2 text-meta"
      : variant === "rows"
        ? "ui-definition-list m-0"
        : "ui-definition-list m-0 grid gap-x-4 gap-y-1 sm:grid-cols-2";
  return createElement(
    "dl",
    { ...rest, "data-variant": variant, className: cn(base, className) },
    items.map((item) => renderItem(item, variant)),
  );
}
