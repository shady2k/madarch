import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiProgressBreakdownProps,
  type UiProgressLink,
  type UiProgressSegment,
  type UiProgressSegmentTone,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const TONE_CLASSES: Readonly<Record<UiProgressSegmentTone, string>> = {
  neutral: "text-ink",
  positive: "text-[var(--facet-code)]",
  accent: "text-[var(--facet-proc)]",
  warning: "text-[var(--facet-key)]",
  danger: "text-[var(--facet-risk)]",
};

function SegmentCard({
  context,
  segment,
}: {
  readonly context: UiComponentContext;
  readonly segment: UiProgressSegment;
}): ReactElement {
  const Card = context.component("ui.card");
  const toneClass = TONE_CLASSES[segment.tone ?? "neutral"];
  const caption = segment.hint ? `${segment.label} · ${segment.hint}` : segment.label;
  return (
    <Card
      variant="tile"
      className="rounded-[var(--radius-card)] p-4"
      content={
        <div className="flex min-w-0 flex-col gap-1">
          {(() => {
            const text = String(segment.value);
            const numeric = /^[+-]?\d/.test(text);
            return (
              <div
                className={cn(
                  numeric
                    ? "text-[22px] font-semibold leading-tight tabular-nums"
                    : "text-body font-medium leading-tight",
                  numeric ? toneClass : "text-muted",
                )}
              >
                {text}
              </div>
            );
          })()}
          <div className="text-small text-muted [overflow-wrap:anywhere]">{caption}</div>
        </div>
      }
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
        <div className={cn("grid grid-cols-2 gap-3", segments.length === 5 ? "lg:grid-cols-5" : "lg:grid-cols-6")}>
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
