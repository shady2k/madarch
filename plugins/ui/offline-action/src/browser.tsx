import { createElement, Fragment, type ReactElement } from "react";
import { cn, type UiOfflineActionProps, type UiReactComponentProps, type UiTooltipProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

function hintFor(raw: UiOfflineActionProps): string {
  const reason = raw.reason?.trim();
  return reason ? reason : t("unavailable");
}

function tooltipFor(context: UiReactComponentProps<UiOfflineActionProps>["context"]) {
  if (context.hasReactComponent?.("ui.tooltip") === false) return undefined;
  return context.component<UiTooltipProps>("ui.tooltip");
}

function triggerProps(raw: UiOfflineActionProps, hint: string, fallback: boolean) {
  const { offline: _offline, reason: _reason, children: _children, testId, className, ...rest } = raw;
  void _offline;
  void _reason;
  void _children;
  return {
    ...rest,
    tabIndex: raw.tabIndex ?? 0,
    className: cn("inline-flex", className),
    "data-offline": "true",
    ...(testId ? { "data-testid": testId } : {}),
    ...(fallback ? { title: raw.title ?? hint } : {}),
  };
}

export default function OfflineActionPlugin({
  context,
  props,
}: UiReactComponentProps<UiOfflineActionProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiOfflineActionProps;
  if (!raw.offline) return createElement(Fragment, null, raw.children);
  const hint = hintFor(raw);
  const Tooltip = tooltipFor(context);
  if (!Tooltip) return createElement("span", triggerProps(raw, hint, true), raw.children);
  const trigger = createElement("span", triggerProps(raw, hint, false), raw.children);
  return createElement(Tooltip, { content: hint }, trigger);
}
