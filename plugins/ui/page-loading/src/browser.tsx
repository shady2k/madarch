import { createElement, type HTMLAttributes, type ReactElement } from "react";
import { cn, type UiPageLoadingProps, type UiReactComponentProps } from "@madarch/contract-ui";

function strip(raw: UiPageLoadingProps, rest: HTMLAttributes<HTMLDivElement>, testId: string | undefined) {
  if (raw.active === false) return null;
  return createElement(
    "div",
    {
      role: "progressbar",
      "aria-label": raw.label,
      ...rest,
      className: cn("page-loading-strip", raw.className),
      "data-testid": testId ?? "page-loading-strip",
    },
    createElement("div", { "data-state": "indeterminate", className: "h-full w-full", "aria-hidden": "true" }),
  );
}

function page(raw: UiPageLoadingProps, rest: HTMLAttributes<HTMLDivElement>, testId: string | undefined) {
  return createElement(
    "div",
    {
      role: "status",
      ...rest,
      className: cn("page-loading-cold", raw.className),
      "data-testid": testId ?? "page-loading",
    },
    createElement("span", { className: "page-loading-spinner", "aria-hidden": "true" }),
    createElement("span", { className: "ui-visually-hidden" }, raw.label),
  );
}

export default function PageLoadingPlugin({
  context,
  props,
}: UiReactComponentProps<UiPageLoadingProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiPageLoadingProps;
  const { label: _label, variant = "page", active: _active, testId, ...rest } = raw;
  void _label;
  void _active;
  const attrs = rest as HTMLAttributes<HTMLDivElement>;
  return variant === "strip" ? strip(raw, attrs, testId) : page(raw, attrs, testId);
}
