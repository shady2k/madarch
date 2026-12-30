import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import {
  cn,
  type UiComponentContext,
  type UiInlineContentProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

function renderInlineText(context: UiComponentContext, value: string): ReactNode {
  if (!context.hasReactComponent?.("ui.inline-content")) return value;
  const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
  return <InlineContent source={value} className="[font-size:inherit]! [line-height:inherit]! [color:inherit]!" />;
}

const HEADING_SIZE = "!text-[24px] min-[741px]:!text-[26px]";
const SANS_HEADING = "![font-family:var(--font-sans)] !text-[20px] min-[741px]:!text-[24px] !leading-[1.25]";
const DEFAULT_HEADING = `leading-[var(--fs-h1-line)] [font-family:var(--font-sans)] ${HEADING_SIZE}`;
const SECTION_HEADING =
  "m-0 break-words text-h2 leading-[var(--fs-h2-line)] font-semibold text-ink [font-family:var(--font-sans)]";

const hasMarginOverride = (cls: unknown): boolean => typeof cls === "string" && /(?:^|\s)!?(?:m|my|mb)-/.test(cls);

const headingClass = (raw: UiPageHeaderProps): string =>
  cn(
    "m-0 break-words font-semibold tracking-[-0.02em] text-ink",
    raw.compact && "m-0!",
    raw.titleStyle === "sans" ? SANS_HEADING : DEFAULT_HEADING,
    Boolean(raw.hideTitle && raw.titleControl) && "sr-only",
  );

function titleLayout(raw: UiPageHeaderProps) {
  return cn(
    "page-heading flex w-full min-w-0 flex-wrap items-center min-[640px]:w-auto min-[640px]:flex-1",
    raw.compact ? "!gap-1" : "gap-2",
    raw.inlineActions && "mb-0! w-auto flex-1",
    raw.titleControlBefore && "flex-wrap items-start min-[640px]:flex-nowrap min-[640px]:items-center",
  );
}

const headlineHeadingClass = (raw: UiPageHeaderProps): string =>
  cn(headingClass(raw), raw.titleControlBefore && "min-w-0 max-[639px]:basis-full min-[640px]:flex-1");

function LeadingControl({ raw }: { readonly raw: UiPageHeaderProps }): ReactElement | null {
  if (!raw.titleControlBefore || !raw.titleControl) return null;
  return <div className="flex shrink-0 items-center">{raw.titleControl as ReactNode}</div>;
}

function HeadlineTitle({
  context,
  raw,
  inlineBadge,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiPageHeaderProps;
  readonly inlineBadge: boolean;
}): ReactElement {
  const badge = inlineBadge ? (raw.badge as ReactNode) : null;
  const control = raw.titleControl as ReactNode;
  return (
    <div className={titleLayout(raw)}>
      <LeadingControl raw={raw} />
      <h1 id={raw.id} className={headlineHeadingClass(raw)}>
        {renderInlineText(context, raw.title)}
        {!control && badge ? (
          <>
            {"\u00a0"}
            <span className="inline-flex shrink-0 align-middle">{badge}</span>
          </>
        ) : null}
      </h1>
      {raw.titleControlBefore ? null : control}
      {control && badge ? <div className="flex shrink-0 items-center">{badge}</div> : null}
    </div>
  );
}

function PageHeadline({
  context,
  raw,
  inlineBadge,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiPageHeaderProps;
  readonly inlineBadge: boolean;
}): ReactElement {
  return (
    <div
      className={cn(
        "page-headline flex",
        raw.inlineActions
          ? "flex-row flex-nowrap! items-center! justify-between"
          : "flex-col items-start min-[640px]:flex-row min-[640px]:flex-wrap min-[640px]:items-center min-[640px]:justify-between",
        raw.compact ? "!gap-1" : "gap-x-3 gap-y-2",
      )}
    >
      <HeadlineTitle context={context} raw={raw} inlineBadge={inlineBadge} />
      {raw.actions ? (
        <div
          className={cn(
            "flex shrink-0 flex-wrap items-center gap-2",
            raw.actionsFirstOnMobile && "max-[639px]:order-first",
          )}
        >
          {raw.actions as ReactNode}
        </div>
      ) : null}
    </div>
  );
}

function HeaderMeta({
  raw,
  badgeAbove,
}: {
  readonly raw: UiPageHeaderProps;
  readonly badgeAbove: boolean;
}): ReactElement | null {
  if (!raw.breadcrumbs && !(badgeAbove && raw.badge)) return null;
  if (!badgeAbove || !raw.badge) return raw.breadcrumbs ? <>{raw.breadcrumbs as ReactNode}</> : null;
  return (
    <div className="page-header-meta flex flex-wrap items-center gap-2">
      {raw.breadcrumbs ? (raw.breadcrumbs as ReactNode) : null}
      {raw.badge as ReactNode}
    </div>
  );
}

const sectionTitleClass = (raw: UiPageHeaderProps) =>
  cn(SECTION_HEADING, Boolean(raw.hideTitle && raw.titleControl) && "sr-only");

function SectionHeader(context: UiComponentContext, raw: UiPageHeaderProps): ReactElement {
  return (
    <header className={cn("page-header-section flex flex-col gap-1", raw.className)}>
      <div className="page-headline flex flex-wrap items-center justify-between gap-2">
        <div className="page-heading flex min-w-0 flex-wrap items-center gap-2">
          <h2 id={raw.id} className={sectionTitleClass(raw)}>
            {renderInlineText(context, raw.title)}
          </h2>
          {raw.titleControl ? (raw.titleControl as ReactNode) : null}
          {raw.badge ? (
            <div className="flex min-w-0 items-center max-[699px]:order-first max-[699px]:basis-full">
              {raw.badge as ReactNode}
            </div>
          ) : null}
        </div>
        {raw.actions ? <div className="flex flex-wrap items-center gap-2">{raw.actions as ReactNode}</div> : null}
      </div>
      {raw.metadata ? (
        <div className="page-header-metadata flex flex-wrap items-center gap-2">{raw.metadata as ReactNode}</div>
      ) : null}
      {raw.description ? (
        <p className="m-0 text-body text-secondary">{renderInlineText(context, raw.description)}</p>
      ) : null}
      {raw.children ? (raw.children as ReactNode) : null}
    </header>
  );
}

function DefaultPageHeader(context: UiComponentContext, raw: UiPageHeaderProps): ReactElement {
  const badgeAbove = raw.badgePosition === "above";
  const headerClass = cn(
    !hasMarginOverride(raw.className) && "mb-6",
    "flex flex-col gap-2",
    raw.variant === "entity" && "page-header-entity",
    raw.className,
  );
  return createElement(
    "header",
    { className: headerClass } as HTMLAttributes<HTMLElement>,
    <HeaderMeta raw={raw} badgeAbove={badgeAbove} />,
    <PageHeadline context={context} raw={raw} inlineBadge={!badgeAbove} />,
    raw.metadata ? (
      <div className="page-header-metadata flex flex-wrap items-center gap-2">{raw.metadata as ReactNode}</div>
    ) : null,
    raw.lead ? (
      <div className="page-header-lead m-0 max-w-[var(--prose)] break-words text-body leading-[1.6] text-ink">
        {raw.lead as ReactNode}
      </div>
    ) : null,
    raw.description ? (
      <p className="m-0 text-small text-secondary">{renderInlineText(context, raw.description)}</p>
    ) : null,
    raw.children ? (raw.children as ReactNode) : null,
  );
}

export default function PageHeaderPlugin({ context, props }: UiReactComponentProps<UiPageHeaderProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiPageHeaderProps;
  return raw.variant === "section" ? SectionHeader(context, raw) : DefaultPageHeader(context, raw);
}
