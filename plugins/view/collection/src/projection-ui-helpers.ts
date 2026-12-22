export function restoreSheetFocus(event: Event, getTarget?: () => HTMLElement | null): void {
  const target = getTarget?.();
  if (!target?.isConnected) return;
  event.preventDefault();
  target.focus();
}

export function isDesktopViewport(): boolean {
  return typeof window === "undefined" || typeof window.matchMedia !== "function"
    ? true
    : window.matchMedia("(min-width: 700px)").matches;
}

export function visibleViewTrigger(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  const [first, second] = isDesktopViewport() ? ["view-menu", "view-menu-mobile"] : ["view-menu-mobile", "view-menu"];
  return (
    root.querySelector<HTMLElement>(`[data-testid='${first}']`) ??
    root.querySelector<HTMLElement>(`[data-testid='${second}']`)
  );
}

export const ABOUT_VIEW_OPTION = "__about__";
export const activeFilterCount = (facets: Readonly<Record<string, string>>, related: string) =>
  Object.values(facets).filter(Boolean).length + Number(Boolean(related));
export const filterAriaLabel = (base: string, count: number) => (count > 0 ? `${base} (${String(count)})` : base);
