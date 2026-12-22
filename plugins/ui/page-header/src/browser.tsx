import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import { cn, type UiPageHeaderProps, type UiReactComponentProps } from "@madarch/contract-ui";

type HeaderProps = UiPageHeaderProps & {
  readonly titleScale?: "project";
  readonly badgePosition?: "above" | "inline";
};

const headingSize = (scale: "project" | undefined): string =>
  scale === "project" ? "!text-[21px] lg:!text-[26px]" : "!text-[21px] min-[741px]:!text-[26px]";

const hasMarginOverride = (cls: unknown): boolean => typeof cls === "string" && /(?:^|\s)!?(?:m|my|mb)-/.test(cls);

function PageHeadline({
  raw,
  inlineBadge,
}: {
  readonly raw: HeaderProps;
  readonly inlineBadge: boolean;
}): ReactElement {
  return (
    <div className="page-headline flex flex-wrap items-center justify-between gap-3">
      <div className="page-heading flex min-w-0 flex-wrap items-center gap-2">
        <h1
          className={cn(
            "m-0 break-words [overflow-wrap:anywhere] font-semibold leading-[var(--fs-h1-line)] tracking-[-0.02em] text-ink [font-family:var(--font-serif)]",
            headingSize(raw.titleScale),
          )}
        >
          {raw.title}
        </h1>
        {raw.titleControl ? (raw.titleControl as ReactNode) : null}
        {inlineBadge && raw.badge ? (raw.badge as ReactNode) : null}
      </div>
      {raw.actions ? <div className="flex flex-wrap items-center gap-2">{raw.actions as ReactNode}</div> : null}
    </div>
  );
}

function HeaderMeta({
  raw,
  badgeAbove,
}: {
  readonly raw: HeaderProps;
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

export default function PageHeaderPlugin({ context, props }: UiReactComponentProps<UiPageHeaderProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as HeaderProps;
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
    <PageHeadline raw={raw} inlineBadge={!badgeAbove} />,
    raw.description ? <p className="m-0 text-small text-secondary">{raw.description}</p> : null,
    raw.children ? (raw.children as ReactNode) : null,
  );
}
