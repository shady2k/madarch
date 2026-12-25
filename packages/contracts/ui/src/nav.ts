import type { UiButtonProps } from "./components.ts";
import type { UiPageNavigation } from "./page.ts";

export const SIDEBAR_CLASSES = {
  root: "ui-sidebar flex h-full min-h-0 flex-col gap-1 overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))]",
  top: "nav-top-group flex shrink-0 flex-col gap-1 border-b border-line pb-2",
  scroll:
    "nav-scroll-groups flex min-h-[min(4rem,25%)] flex-1 flex-col gap-1 overflow-y-auto overscroll-contain pb-2 pt-1 [scrollbar-gutter:stable]",
  bottom: "nav-bottom-group mt-auto flex shrink-0 flex-col gap-0.5 border-t border-line pt-2",
  linkIdle: "nav-link",
  linkActive: "nav-link nav-current",
  itemIdle: "nav-link my-px",
  itemActive: "nav-link nav-current my-px",
} as const;

export function navLinkProps(
  href: string,
  active: boolean,
  size: UiButtonProps["size"],
  className: string,
  onNavigate?: () => void,
): UiButtonProps {
  return {
    variant: "nav",
    ...(size !== undefined ? { size } : {}),
    href,
    className,
    ...(active ? { "aria-current": "page" as const } : {}),
    ...(onNavigate ? { onClick: onNavigate } : {}),
  };
}

export function isNavPageVisible(
  nav: UiPageNavigation | undefined,
  operations: readonly { readonly name: string }[],
): boolean {
  if (!nav || nav.hidden) return false;
  const required = nav.anyOperation;
  return !required?.length || required.some((op) => operations.some(({ name }) => name === op));
}
