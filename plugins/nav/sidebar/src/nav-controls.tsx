import type { ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiSidebarProps,
} from "@madarch/contract-ui";

type NavPage = NonNullable<UiComponentContext["pages"]>[number];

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

function isPageVisible(item: NavPage, operations: UiComponentContext["operations"]): boolean {
  const nav = item.page.nav;
  if (!nav || nav.hidden) return false;
  const required = nav.anyOperation;
  return !required?.length || required.some((op) => operations.some(({ name }) => name === op));
}

function isLinkActive(item: NavPage, route: readonly string[], activePage?: UiSidebarProps["activePage"]): boolean {
  return Boolean(
    activePage && hashHref(...activePage.route) === hashHref(...route) && activePage.pageId === item.pageId,
  );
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
  const pages = (context.pages ?? []).filter(
    (item) => isPageVisible(item, context.operations) && (item.page.nav?.section ?? "top") === section,
  );
  const extra = section === "bottom" ? "sticky bottom-0 mt-auto border-t border-line bg-chrome" : "";
  return (
    <>
      {pages.map((item) => {
        const active = isLinkActive(item, route, activePage);
        return (
          <a
            key={item.pageId}
            href={item.href}
            aria-current={active ? "page" : undefined}
            onClick={onNavigate}
            className={`nav-link flex items-center gap-2.5 rounded-[var(--radius-row)] px-[10px] py-[9px] text-small no-underline ${active ? "nav-current bg-[var(--surface-active)] text-ink" : "text-secondary hover:bg-[var(--surface-hover)] hover:text-ink"} ${extra}`}
          >
            <Icon name={item.page.nav?.icon ?? "file-text"} size={16} />
            {item.page.title ?? item.page.id}
          </a>
        );
      })}
    </>
  );
}
