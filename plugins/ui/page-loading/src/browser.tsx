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

export default function PageLoadingPlugin({
  context,
  props,
}: UiReactComponentProps<UiPageLoadingProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiPageLoadingProps;
  const { label: _label, variant: _variant, active: _active, testId, ...rest } = raw;
  void _label;
  void _variant;
  void _active;
  return strip(raw, rest as HTMLAttributes<HTMLDivElement>, testId);
}
