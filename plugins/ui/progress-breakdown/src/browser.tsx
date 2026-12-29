import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiProgressBreakdownProps,
  type UiProgressLink,
  type UiProgressSegment,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function SegmentCard({
  context,
  segment,
}: {
  readonly context: UiComponentContext;
  readonly segment: UiProgressSegment;
}): ReactElement {
  const Card = context.component("ui.card");
  return (
    <Card
      variant="tile"
      title={String(segment.value)}
      description={segment.hint ? `${segment.label} · ${segment.hint}` : segment.label}
    />
  );
}

function LinkButton({
  context,
  link,
}: {
  readonly context: UiComponentContext;
  readonly link: UiProgressLink;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  if (link.href) {
    return (
      <Button href={link.href} variant="outline" size="sm">
        {link.label}
      </Button>
    );
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => link.onSelect?.()}>
      {link.label}
    </Button>
  );
}

function BreakdownHeader({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiProgressBreakdownProps;
}): ReactElement | null {
  if (raw.title === undefined && raw.description === undefined && raw.totalLabel === undefined) return null;
  const title = raw.title ?? t("breakdown");
  const description = raw.totalLabel ?? raw.description;
  const PageHeader = context.component("ui.page-header");
  return <PageHeader variant="section" title={title} {...(description ? { description } : {})} />;
}

export default function ProgressBreakdownPlugin({
  context,
  props,
}: UiReactComponentProps<UiProgressBreakdownProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiProgressBreakdownProps;
  const segments = raw.segments;
  const links = raw.links ?? [];
  return (
    <section
      data-testid={raw.testId ?? "progress-breakdown"}
      className={cn("ui-progress-breakdown flex min-w-0 flex-col gap-3", raw.className)}
    >
      <BreakdownHeader context={context} raw={raw} />
      {segments.length ? (
        <div className={cn("grid grid-cols-2 gap-2", segments.length === 5 ? "lg:grid-cols-5" : "lg:grid-cols-6")}>
          {segments.map((segment, index) => (
            <SegmentCard key={segment.id ?? String(index)} context={context} segment={segment} />
          ))}
        </div>
      ) : null}
      {links.length ? (
        <div className="flex flex-wrap items-center gap-2" aria-label={t("links")}>
          {links.map((link) => (
            <LinkButton key={link.id ?? link.label} context={context} link={link} />
          ))}
        </div>
      ) : null}
      {raw.children as ReactNode}
    </section>
  );
}
