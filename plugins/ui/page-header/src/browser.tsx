import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import { cn, type UiPageHeaderProps, type UiReactComponentProps } from "@madarch/contract-ui";

type HeaderProps = UiPageHeaderProps & { titleScale?: "project" };

const headingSize = (scale: "project" | undefined) =>
  scale === "project" ? "text-[21px] lg:text-[26px]" : "text-title";

function PageHeadline({ raw }: { readonly raw: HeaderProps }): ReactElement {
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
        {raw.badge ? (raw.badge as ReactNode) : null}
      </div>
      {raw.actions ? <div className="flex flex-wrap items-center gap-2">{raw.actions as ReactNode}</div> : null}
    </div>
  );
}

export default function PageHeaderPlugin({ context, props }: UiReactComponentProps<UiPageHeaderProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as HeaderProps;
  const headerClass = cn("mb-6 flex flex-col gap-2", raw.variant === "entity" && "page-header-entity", raw.className);
  return createElement(
    "header",
    { className: headerClass } as HTMLAttributes<HTMLElement>,
    raw.breadcrumbs ? (raw.breadcrumbs as ReactNode) : null,
    <PageHeadline raw={raw} />,
    raw.description ? <p className="m-0 text-small text-secondary">{raw.description}</p> : null,
    raw.children ? (raw.children as ReactNode) : null,
  );
}
