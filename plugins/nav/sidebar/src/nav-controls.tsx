import type { ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiPageDefinition,
  type UiSidebarProps,
} from "@madarch/contract-ui";

export function GroupToggle({
  context,
  label,
  open,
  onToggle,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button
      variant="ghost"
      size="content"
      className="nav-group w-full justify-start px-[10px] py-[9px]"
      aria-expanded={open}
      onClick={onToggle}
    >
      <span className={open ? "rotate-90" : undefined}>
        <Icon name="chevron-right" size={14} />
      </span>
      <Icon name="folder" size={16} />
      <span>{label}</span>
    </Button>
  );
}

function isSingleSegmentRoute(
  page: UiPageDefinition,
): page is UiPageDefinition & { readonly route: { readonly prefix: string; readonly arity?: number } } {
  return Boolean(page.route?.prefix) && (page.route?.arity === undefined || page.route.arity === 1);
}

function isCanonicalSingleSegmentTarget(pages: readonly UiPageDefinition[], page: UiPageDefinition): boolean {
  if (!isSingleSegmentRoute(page)) return false;
  const owner = pages.find(
    (candidate) => isSingleSegmentRoute(candidate) && candidate.route.prefix === page.route.prefix,
  );
  return owner?.id === page.id;
}

function isPageVisible(
  pages: readonly UiPageDefinition[],
  page: UiPageDefinition,
  operations: UiComponentContext["operations"],
): boolean {
  if (!page.nav || page.nav.hidden || !isCanonicalSingleSegmentTarget(pages, page)) return false;
  const required = page.nav.anyOperation;
  return !required?.length || required.some((op) => operations.some(({ name }) => name === op));
}

function isLinkActive(
  page: UiPageDefinition,
  prefix: string,
  route: readonly string[],
  activePage?: UiSidebarProps["activePage"],
): boolean {
  if (activePage && hashHref(...activePage.route) === hashHref(...route)) {
    return activePage.page.id === page.id;
  }
  return route[0] === prefix && (page.route?.arity === undefined || page.route.arity === route.length);
}

export function PageLinks({
  context,
  section,
  route,
  activePage,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly section: "top" | "bottom";
  readonly route: readonly string[];
  readonly activePage?: UiSidebarProps["activePage"];
  readonly onNavigate: (() => void) | undefined;
}): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  const allPages = context.pages ?? [];
  const pages = allPages.filter(
    (page) => isPageVisible(allPages, page, context.operations) && (page.nav?.section ?? "top") === section,
  );
  const extra = section === "bottom" ? "sticky bottom-0 mt-auto border-t border-line bg-chrome" : "";
  return (
    <>
      {pages.map((page) => {
        const prefix = page.route?.prefix ?? page.id;
        const active = isLinkActive(page, prefix, route, activePage);
        return (
          <a
            key={page.id}
            href={hashHref(prefix)}
            aria-current={active ? "page" : undefined}
            onClick={onNavigate}
            className={`nav-link flex items-center gap-2.5 rounded-[var(--radius-row)] px-[10px] py-[9px] text-small no-underline ${active ? "nav-current bg-[var(--surface-active)] text-ink" : "text-secondary hover:bg-[var(--surface-hover)] hover:text-ink"} ${extra}`}
          >
            <Icon name={page.nav?.icon ?? "file-text"} size={16} />
            {page.title ?? page.id}
          </a>
        );
      })}
    </>
  );
}
