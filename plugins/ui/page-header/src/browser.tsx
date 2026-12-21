import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import { cn, type UiPageHeaderProps, type UiReactComponentProps } from "@madarch/contract-ui";

export default function PageHeaderPlugin({ context, props }: UiReactComponentProps<UiPageHeaderProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiPageHeaderProps;
  const { title, description, badge, breadcrumbs, actions, children, className, ...rest } = raw;

  return createElement(
    "header",
    {
      className: cn("mb-6 flex flex-col gap-2", className),
      ...(rest as HTMLAttributes<HTMLElement>),
    },
    breadcrumbs ? (breadcrumbs as ReactNode) : null,
    <div className="page-headline flex flex-wrap items-center justify-between gap-3">
      <div className="page-heading flex flex-wrap items-center gap-2">
        <h1 className="m-0 text-title font-semibold tracking-tight text-ink [font-family:var(--font-serif)]">
          {title}
        </h1>
        {badge ? (badge as ReactNode) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions as ReactNode}</div> : null}
    </div>,
    description ? <p className="m-0 text-small text-secondary">{description}</p> : null,
    children ? (children as ReactNode) : null,
  );
}
