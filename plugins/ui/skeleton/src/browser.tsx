import { createElement, type ReactElement } from "react";
import type { UiReactComponentProps, UiSkeletonProps } from "@madarch/contract-ui";

export default function Skeleton({ props }: UiReactComponentProps<UiSkeletonProps>): ReactElement {
  return createElement(
    "div",
    { role: "status", className: "flex flex-col gap-2" },
    <span className="sr-only">{props?.label}</span>,
    <div
      aria-hidden="true"
      className="ui-skeleton h-5 w-2/5 max-w-full rounded-[var(--radius-row)] bg-[var(--surface-active)] motion-safe:animate-pulse motion-reduce:animate-none"
    />,
    <div
      aria-hidden="true"
      className="ui-skeleton h-16 max-w-full rounded-[var(--radius-row)] bg-[var(--surface-active)] motion-safe:animate-pulse motion-reduce:animate-none"
    />,
  );
}
