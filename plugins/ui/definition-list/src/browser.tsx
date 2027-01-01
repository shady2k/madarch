import { createElement, type ReactElement, type ReactNode } from "react";
import {
  cn,
  type UiDefinitionListItem,
  type UiDefinitionListProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

function renderTableItem(item: UiDefinitionListItem): ReactElement {
  return (
    <div
      key={item.id}
      className="grid min-w-0 grid-cols-[minmax(120px,180px)_minmax(0,1fr)] items-baseline gap-x-4 border-b border-[var(--border-subtle)] py-2.5 max-[560px]:grid-cols-1 max-[560px]:gap-y-0.5"
    >
      <dt className="text-small text-secondary">{item.label as ReactNode}</dt>
      <dd
        className={
          item.mono
            ? "m-0 whitespace-pre-line break-all font-mono text-code text-ink"
            : "m-0 whitespace-pre-line break-words [overflow-wrap:anywhere] text-small text-ink"
        }
      >
        {item.value as ReactNode}
      </dd>
    </div>
  );
}

function renderRuledItem(item: UiDefinitionListItem): ReactElement {
  return (
    <div key={item.id} className="ui-definition-row" data-align={item.align ?? "start"}>
      <dt>{item.label as ReactNode}</dt>
      <dd>{item.value as ReactNode}</dd>
    </div>
  );
}

function renderItem(item: UiDefinitionListItem, variant: "default" | "compact" | "rows" | "ruled"): ReactElement {
  if (variant === "ruled") return renderRuledItem(item);
  if (variant === "rows") return renderTableItem(item);
  if (variant === "compact") {
    return (
      <div key={item.id} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
        <dt className="shrink-0 text-muted">{item.label as ReactNode}:</dt>
        <dd
          className={item.mono ? "m-0 break-all font-mono text-ink" : "m-0 min-w-0 [overflow-wrap:anywhere] text-ink"}
        >
          {item.value as ReactNode}
        </dd>
      </div>
    );
  }
  return (
    <div key={item.id} className="min-w-0 border-b border-[var(--border-subtle)] py-1.5">
      <dt className="text-small text-secondary">{item.label as ReactNode}</dt>
      <dd
        className={
          item.mono
            ? "m-0 break-all font-mono text-code text-ink"
            : "m-0 break-words [overflow-wrap:anywhere] text-body text-ink"
        }
      >
        {item.value as ReactNode}
      </dd>
    </div>
  );
}

export default function DefinitionList({ props }: UiReactComponentProps<UiDefinitionListProps>): ReactElement {
  const { items, variant = "default", className, ...rest } = props ?? { items: [] };
  const base =
    variant === "compact"
      ? "ui-definition-list m-0 flex flex-wrap items-baseline gap-x-5 gap-y-1.5 rounded-[var(--radius-card)] border border-line bg-[var(--surface-subtle)] px-3 py-2 text-meta"
      : variant === "rows"
        ? "ui-definition-list m-0"
        : variant === "ruled"
          ? "ui-definition-list ui-definition-list-ruled m-0"
          : "ui-definition-list m-0 grid gap-x-4 gap-y-1 sm:grid-cols-2";
  return createElement(
    "dl",
    { ...rest, "data-variant": variant, className: cn(base, className) },
    items.map((item) => renderItem(item, variant)),
  );
}
