import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiDetailInspectorItem,
  type UiDetailInspectorProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function DetailHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiDetailInspectorProps;
}): ReactElement | null {
  if (raw.title === undefined && raw.description === undefined && raw.actions === undefined) return null;
  const PageHeader = context.component("ui.page-header");
  return (
    <PageHeader
      variant="section"
      title={raw.title ?? t("details")}
      {...(raw.description ? { description: raw.description } : {})}
      {...(raw.actions ? { actions: raw.actions } : {})}
    />
  );
}

function DetailLabel({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: UiDetailInspectorItem;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  if (item.href) {
    return (
      <Button href={item.href} variant={item.active ? "default" : "outline"} size="sm">
        {item.label}
      </Button>
    );
  }
  if (item.onSelect) {
    return (
      <Button
        type="button"
        variant={item.active ? "default" : "outline"}
        size="sm"
        aria-pressed={item.active === true}
        onClick={item.onSelect}
      >
        {item.label}
      </Button>
    );
  }
  return <span className="text-small font-medium text-ink">{item.label}</span>;
}

function DetailItem({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: UiDetailInspectorItem;
}): ReactElement {
  const DefinitionList = context.component("ui.definition-list");
  return (
    <div data-detail-item={item.id} className="flex min-w-0 flex-col gap-2 border-b border-line pb-2 last:border-b-0">
      <DetailLabel context={context} item={item} />
      {item.description ? <p className="m-0 text-small text-secondary">{item.description}</p> : null}
      {item.value !== undefined ? (
        <DefinitionList
          variant="compact"
          items={[{ id: "value", label: item.label, value: item.value as ReactNode }]}
        />
      ) : null}
      {item.children as ReactNode}
    </div>
  );
}

export default function DetailInspectorPlugin({
  context,
  props,
}: UiReactComponentProps<UiDetailInspectorProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiDetailInspectorProps;
  const items = raw.items;
  return (
    <section
      data-testid={raw.testId ?? "detail-inspector"}
      className={cn("ui-detail-inspector flex min-w-0 flex-col gap-3", raw.className)}
    >
      <DetailHeader context={context} raw={raw} />
      {items.length ? (
        <div role="group" aria-label={t("details")} className="flex min-w-0 flex-col gap-2">
          {items.map((item, index) => (
            <DetailItem key={item.id ?? String(index)} context={context} item={item} />
          ))}
        </div>
      ) : null}
      {raw.form as ReactNode}
      {raw.children as ReactNode}
    </section>
  );
}
