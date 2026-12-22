import type { ReactElement } from "react";
import {
  hashHref,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiSidebarProps,
} from "@madarch/contract-ui";
import { PAGE_COUNT_OPS } from "./areas.ts";

type NavPage = NonNullable<UiComponentContext["pages"]>[number];

const BOTTOM_ORDER: Readonly<Record<string, number>> = {
  automations: 0,
  events: 1,
  settings: 2,
};

const LINK_BASE =
  "nav-link flex w-full items-center gap-2.5 border-0 !rounded-[var(--radius-row)] !px-[10px] !py-[9px] text-small !font-normal no-underline";
const LINK_ACTIVE = "nav-current bg-[var(--surface-active)] !text-ink";
const LINK_IDLE = "text-secondary";

export function navLinkProps(href: string, active: boolean, className: string, onNavigate?: () => void): UiButtonProps {
  return {
    variant: "ghost",
    size: "content",
    href,
    className,
    ...(active ? { "aria-current": "page" as const } : {}),
    ...(onNavigate ? { onClick: onNavigate } : {}),
  };
}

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

function selectSectionPages(
  pages: UiComponentContext["pages"],
  operations: UiComponentContext["operations"],
  section: "top" | "bottom",
): readonly NavPage[] {
  const matched = (pages ?? []).filter(
    (item) => isPageVisible(item, operations) && (item.page.nav?.section ?? "top") === section,
  );
  if (section !== "bottom") return matched;
  return [...matched].sort((a, b) => (BOTTOM_ORDER[a.pageId] ?? 99) - (BOTTOM_ORDER[b.pageId] ?? 99));
}

function PageCountBadge({ context, total }: { readonly context: UiComponentContext; readonly total?: number }) {
  if (total === undefined) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Badge variant="outline" className="nav-count" data-facet="key">
      {String(total)}
    </Badge>
  );
}

function PageLinkRow({
  context,
  item,
  active,
  total,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly item: NavPage;
  readonly active: boolean;
  readonly total?: number;
  readonly onNavigate: (() => void) | undefined;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button {...navLinkProps(item.href, active, `${LINK_BASE} ${active ? LINK_ACTIVE : LINK_IDLE}`, onNavigate)}>
      <Icon name={item.page.nav?.icon ?? "file-text"} size={16} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{item.page.title ?? item.page.id}</span>
      <PageCountBadge context={context} {...(total !== undefined ? { total } : {})} />
    </Button>
  );
}

function BottomLinks({ links }: { readonly links: readonly ReactElement[] }): ReactElement {
  return (
    <div
      className="nav-bottom-group mt-auto flex shrink-0 flex-col gap-0.5 border-t border-line pt-2"
      data-section="bottom"
    >
      {links}
    </div>
  );
}

export function PageLinks({
  context,
  section,
  route,
  counts,
  activePage,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly section: "top" | "bottom";
  readonly route: readonly string[];
  readonly counts?: ReadonlyMap<string, number>;
  readonly activePage?: UiSidebarProps["activePage"];
  readonly onNavigate: (() => void) | undefined;
}): ReactElement | null {
  const pages = selectSectionPages(context.pages, context.operations, section);
  if (!pages.length) return null;
  const links = pages.map((item) => {
    const countOp = section === "top" ? PAGE_COUNT_OPS[item.pageId] : undefined;
    const total = countOp ? counts?.get(countOp) : undefined;
    return (
      <PageLinkRow
        key={item.pageId}
        context={context}
        item={item}
        active={isLinkActive(item, route, activePage)}
        onNavigate={onNavigate}
        {...(total !== undefined ? { total } : {})}
      />
    );
  });
  if (section === "bottom") return <BottomLinks links={links} />;
  return <>{links}</>;
}
