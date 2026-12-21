import { createElement, type ReactElement } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";

export default function Skeleton({ props }: UiReactComponentProps<{ label: string }>): ReactElement {
  return createElement(
    "div",
    { role: "status", className: "flex flex-col gap-2" },
    <span className="sr-only">{props?.label}</span>,
    <div aria-hidden="true" className="h-5 w-2/5 rounded bg-[var(--surface-soft)] motion-safe:animate-pulse" />,
    <div aria-hidden="true" className="h-16 rounded bg-[var(--surface-soft)] motion-safe:animate-pulse" />,
  );
}
