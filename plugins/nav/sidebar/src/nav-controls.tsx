import type { ReactElement } from "react";
import {
  hashHref,
  isNavPageVisible,
  navLinkProps,
  SIDEBAR_CLASSES,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiSidebarProps,
} from "@madarch/contract-ui";

type NavPage = NonNullable<UiComponentContext["pages"]>[number];

const BOTTOM_ORDER: Readonly<Record<string, number>> = {
  automations: 0,
  events: 1,
  settings: 2,
};

const { linkActive: LINK_ACTIVE, linkIdle: LINK_IDLE } = SIDEBAR_CLASSES;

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
    (item) => isNavPageVisible(item.page.nav, operations) && (item.page.nav?.section ?? "top") === section,
  );
  if (section !== "bottom") return matched;
  return [...matched].sort((a, b) => (BOTTOM_ORDER[a.pageId] ?? 99) - (BOTTOM_ORDER[b.pageId] ?? 99));
}

function PageCountBadge({ context, total }: { readonly context: UiComponentContext; readonly total?: number }) {
  if (total === undefined) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Badge variant="key" className="nav-count">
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
    <Button {...navLinkProps(item.href, active, "default", active ? LINK_ACTIVE : LINK_IDLE, onNavigate)}>
      <Icon name={item.page.nav?.icon ?? "file-text"} size={16} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{item.page.title ?? item.page.id}</span>
      <PageCountBadge context={context} {...(total !== undefined ? { total } : {})} />
    </Button>
  );
}

function BottomLinks({ links }: { readonly links: readonly ReactElement[] }): ReactElement {
  return (
    <div className={SIDEBAR_CLASSES.bottom} data-section="bottom">
      {links}
    </div>
  );
}

export function PageLinks({
  context,
  section,
  route,
  counts,
  pageCountOps,
  activePage,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly section: "top" | "bottom";
  readonly route: readonly string[];
  readonly counts?: ReadonlyMap<string, number>;
  readonly pageCountOps?: Readonly<Record<string, string>>;
  readonly activePage?: UiSidebarProps["activePage"];
  readonly onNavigate: (() => void) | undefined;
}): ReactElement | null {
  const pages = selectSectionPages(context.pages, context.operations, section);
  if (!pages.length) return null;
  const links = pages.map((item) => {
    const countOp = section === "top" ? pageCountOps?.[item.pageId] : undefined;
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
