import type { ReactElement, ReactNode } from "react";
import {
  cn,
  hashHref,
  resolveNavigationPages,
  SIDEBAR_CLASSES,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiNavigationProps,
  type UiSidebarProps,
  type UiWorkspaceNavigationPageOption,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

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

function LegacyNavigationLink({
  context,
  props,
}: {
  readonly context: UiComponentContext;
  readonly props: UiNavigationProps;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const active = Boolean(
    props.active ??
    props.current ??
    (props["aria-current"] !== undefined && props["aria-current"] !== false && props["aria-current"] !== "false"),
  );
  const count = props.count ?? props.total;
  const badge =
    count === undefined || count === "" ? undefined : (
      <Badge variant={props.countVariant ?? props.facet ?? "outline"} className="nav-count">
        {String(count)}
      </Badge>
    );
  const text = props.text ?? props.label ?? props.children ?? "";
  const children: ReactNode =
    props.pending === undefined ? (
      (text as ReactNode)
    ) : (
      <>
        {text as ReactNode}
        <span className="ml-1">{props.pending}</span>
      </>
    );
  const depth = props.depth ?? 0;
  const className = cn(
    depth > 0
      ? active
        ? SIDEBAR_CLASSES.itemActive
        : SIDEBAR_CLASSES.itemIdle
      : active
        ? SIDEBAR_CLASSES.linkActive
        : SIDEBAR_CLASSES.linkIdle,
    depth === 1 && "pl-[30px]",
    depth === 2 && "pl-[42px]",
    props.empty && !active && "text-muted",
    props.className,
  );
  const trailing = props.trailing ?? badge;
  const buttonProps = {
    variant: "nav",
    size: props.size ?? (depth > 0 ? "sm" : "default"),
    className,
    ...(props.href !== undefined ? { href: props.href } : {}),
    ...(props.icon !== undefined ? { icon: props.icon } : {}),
    ...(props.iconTone !== undefined ? { iconTone: props.iconTone } : {}),
    ...(trailing !== undefined ? { trailing } : {}),
    ...(active ? { "aria-current": "page" as const } : {}),
    ...(props.onNavigate !== undefined ? { onClick: props.onNavigate } : {}),
  } as UiButtonProps;
  return <Button {...buttonProps}>{children}</Button>;
}

export function NavigationLink({
  context,
  ...props
}: UiNavigationProps & { readonly context: UiComponentContext }): ReactElement {
  const Navigation = context.component<UiNavigationProps>("ui.navigation");
  const navProps = {
    ...props,
    fallback: () => <LegacyNavigationLink context={context} props={props} />,
  } as UiNavigationProps;
  return <Navigation {...navProps} />;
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
  return (
    <NavigationLink
      context={context}
      href={item.href}
      text={item.page.title ?? item.page.id}
      icon={item.page.nav?.icon ?? "file-text"}
      iconTone="default"
      active={active}
      size="default"
      {...(total !== undefined ? { count: total, countVariant: "key" as const } : {})}
      {...(onNavigate !== undefined ? { onNavigate } : {})}
    />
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
  return (
    <NavigationLink
      context={context}
      href="#"
      text={t("home")}
      icon="home"
      iconTone="muted"
      active={isHome}
      size="sm"
      className="my-px"
      {...(onNavigate !== undefined ? { onNavigate } : {})}
    />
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
  return <>{links}</>;
}

function isElement(value: ReactElement | null): value is ReactElement {
  return value !== null;
}
