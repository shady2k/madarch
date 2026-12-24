import type { ReactElement } from "react";
import {
  hashHref,
  resolveNavigationPages,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiSidebarProps,
  type UiWorkspaceNavigationPageOption,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type NavPage = NonNullable<UiComponentContext["pages"]>[number];

const LINK_ACTIVE = "nav-link nav-current";
const LINK_IDLE = "nav-link";
const HOME_ACTIVE = "nav-link nav-current my-px";
const HOME_IDLE = "nav-link my-px";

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

function pageSection(nav: NavPage["page"]["nav"]): "top" | "bottom" {
  return nav?.section === "bottom" ? "bottom" : "top";
}

function pageIcon(nav: NavPage["page"]["nav"]): string {
  return nav?.icon ?? "file-text";
}

function pageOptionRules(
  item: NavPage,
  nav: NavPage["page"]["nav"],
): Pick<UiWorkspaceNavigationPageOption, "hidden" | "requiresAll" | "anyOperation"> {
  const requiresAll = item.page.requiresAll?.length ? { requiresAll: item.page.requiresAll } : {};
  const anyOperation = nav?.anyOperation?.length ? { anyOperation: nav.anyOperation } : {};
  return { hidden: Boolean(nav?.hidden), ...requiresAll, ...anyOperation };
}

function pageOption(item: NavPage): UiWorkspaceNavigationPageOption {
  const nav = item.page.nav;
  return {
    id: item.pageId,
    label: item.page.title ?? item.page.id,
    icon: pageIcon(nav),
    section: pageSection(nav),
    available: Boolean(item.href),
    hasNav: Boolean(nav),
    ...pageOptionRules(item, nav),
  };
}

function sidebarPageOptions(context: UiComponentContext): readonly UiWorkspaceNavigationPageOption[] {
  const home: UiWorkspaceNavigationPageOption = {
    id: "home",
    label: t("home"),
    icon: "home",
    section: "top",
    hasNav: true,
  };
  const pages = (context.pages ?? []).filter((item) => item.pageId !== "home").map(pageOption);
  return [home, ...pages];
}

function PageCountBadge({ context, total }: { readonly context: UiComponentContext; readonly total?: number }) {
  if (total === undefined || total <= 0) return null;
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

function HomeLink({
  context,
  isHome,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly isHome: boolean;
  readonly onNavigate?: (() => void) | undefined;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button {...navLinkProps("#", isHome, "sm", isHome ? HOME_ACTIVE : HOME_IDLE, onNavigate)}>
      <Icon name="home" size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate">{t("home")}</span>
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

interface PageLinksProps {
  readonly context: UiComponentContext;
  readonly section: "top" | "bottom";
  readonly route: readonly string[];
  readonly counts?: ReadonlyMap<string, number>;
  readonly pageCountOps?: Readonly<Record<string, string>>;
  readonly activePage?: UiSidebarProps["activePage"];
  readonly isHome?: boolean;
  readonly onNavigate: (() => void) | undefined;
}

function countForPage(
  id: string,
  props: Pick<PageLinksProps, "section" | "pageCountOps" | "counts">,
): number | undefined {
  const countOp = props.section === "top" ? props.pageCountOps?.[id] : undefined;
  return countOp ? props.counts?.get(countOp) : undefined;
}

function renderPageLink(
  option: UiWorkspaceNavigationPageOption,
  props: PageLinksProps,
  rawById: ReadonlyMap<string, NavPage>,
): ReactElement | null {
  if (option.id === "home") {
    return <HomeLink key="home" context={props.context} isHome={Boolean(props.isHome)} onNavigate={props.onNavigate} />;
  }
  const item = rawById.get(option.id);
  if (!item) return null;
  const total = countForPage(option.id, props);
  return (
    <PageLinkRow
      key={option.id}
      context={props.context}
      item={item}
      active={isLinkActive(item, props.route, props.activePage)}
      onNavigate={props.onNavigate}
      {...(total !== undefined ? { total } : {})}
    />
  );
}

export function PageLinks(props: PageLinksProps): ReactElement | null {
  const { context, section } = props;
  const pages = resolveNavigationPages(
    sidebarPageOptions(context),
    context.operations,
    context.navigation?.navigation ?? null,
  ).filter((option) => (option.section ?? "top") === section);
  if (!pages.length) return null;
  const rawById = new Map((context.pages ?? []).map((item) => [item.pageId, item]));
  const links = pages.map((option) => renderPageLink(option, props, rawById)).filter(isElement);
  if (section === "bottom") return <BottomLinks links={links} />;
  return <>{links}</>;
}

function isElement(value: ReactElement | null): value is ReactElement {
  return value !== null;
}
